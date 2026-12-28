import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { UserError } from "../errors.ts";
import { formDateien } from "../teil-upload.ts";
import { authMiddleware, verkaufMiddleware } from "../middleware.ts";
import { draftVersionSchema } from "./schemas.ts";
import { deliverSoon } from "../modules/ablage/index.ts";
import { MAX_DOCUMENT_SIZE } from "../modules/belege/index.ts";
import {
  addInvoiceAttachment,
  addNextInvoiceAttachment,
  addQuoteAttachment,
  addRecurringAttachment,
  attachDeliveryNoteToInvoice,
  deliveryNotesForInvoice,
  addQuoteDefaultAttachment,
  listQuoteDefaultAttachments,
  InvoiceError,
  MAX_INVOICE_ATTACHMENTS,
  QuoteError,
  RecurringError,
  removeInvoiceAttachment,
  removeQuoteAttachment,
  removeQuoteDefaultAttachment,
  removeRecurringAttachment,
  uploadInvoiceAttachment,
  nurEntwurf,
} from "../modules/rechnungen/index.ts";

/**
 * Zusätzliche Anhänge an Rechnung (#272) oder Angebot (#415), dazu die Standardanhänge für Angebote in den Einstellungen und
 * die Anhänge einer wiederkehrenden Rechnung (#2165), für jede oder nur für die nächste Rechnung
 */
const attachmentKind = z.enum(["rechnung", "angebot", "standard", "vorlage", "vorlage-naechste"]);
export type AttachmentKind = z.infer<typeof attachmentKind>;

type UploadedFile = { bytes: Uint8Array; filename: string };
type Actions = {
  /** Mit `basis` der neue Stand des Entwurfs, null nach der Änderung eines anderen (draft-version.ts) */
  add: (actor: string, ownerId: string, file: UploadedFile, basis?: string) => Promise<{ id: string; duplicate: boolean; version?: string | null }>;
  remove: (actor: string, ownerId: string, id: string, basis?: string) => Promise<{ version?: string | null }>;
  /** Ohne Beleg: die Standardanhänge hängen an keinem */
  owned: boolean;
  noun: string;
  perOwner: string;
};

const ACTIONS: Record<AttachmentKind, Actions> = {
  rechnung: { add: uploadInvoiceAttachment, remove: removeInvoiceAttachment, owned: true, noun: "Rechnung", perOwner: "je Rechnung" },
  angebot: { add: addQuoteAttachment, remove: removeQuoteAttachment, owned: true, noun: "Angebot", perOwner: "je Angebot" },
  vorlage: { add: addRecurringAttachment, remove: removeRecurringAttachment, owned: true, noun: "Vorlage", perOwner: "je Vorlage" },
  "vorlage-naechste": { add: addNextInvoiceAttachment, remove: removeRecurringAttachment, owned: true, noun: "Vorlage", perOwner: "je Vorlage" },
  standard: {
    add: (actor, _ownerId, file) => addQuoteDefaultAttachment(actor, file),
    remove: async (actor, _ownerId, id) => {
      await removeQuoteDefaultAttachment(actor, id);
      return {};
    },
    owned: false,
    noun: "Einstellung",
    perOwner: "als Standardanhänge",
  },
};

/** „vertrieb“ (#607): Anhänge an Angeboten und Rechnungsentwürfen; Standardanhänge sind eine Einstellung, Vorlagen ändert der Inhaber */
async function pruefeAnhang(role: string, kind: AttachmentKind, ownerId: string) {
  if (role !== "vertrieb") return;
  if (kind === "standard") throw new UserError("Standardanhänge ändert der Inhaber.");
  if (kind === "vorlage" || kind === "vorlage-naechste") throw new UserError("Anhänge an Vorlagen ändert der Inhaber.");
  if (kind === "rechnung") await nurEntwurf(ownerId);
}

/** Ohne Beleg steht hier keine ID; die Aktionen der Standardanhänge lesen sie nicht */
const NO_OWNER = "";

/** Zusätzliche PDF-Anhänge an einen Entwurf hängen; jede Datei mit eigenem Ergebnis */
export const uploadInvoiceAttachments = createServerFn({ method: "POST" })
  .middleware([verkaufMiddleware])
  .validator((data: unknown) => {
    if (!(data instanceof FormData)) throw new UserError("FormData erwartet");
    const kind = attachmentKind.safeParse(data.get("kind"));
    if (!kind.success) throw new UserError("Unbekannte Belegart.");
    const actions = ACTIONS[kind.data];
    const ownerId = actions.owned ? z.uuid().safeParse(data.get("ownerId")) : { success: true as const, data: NO_OWNER };
    if (!ownerId.success) throw new UserError(`${actions.noun} fehlt.`);
    const files = formDateien(data, "files");
    if (files.length === 0) throw new UserError("Keine Datei ausgewählt.");
    if (files.length > MAX_INVOICE_ATTACHMENTS) throw new UserError(`Höchstens ${MAX_INVOICE_ATTACHMENTS} Anhänge ${actions.perOwner}.`);
    const basis = data.get("basis");
    const parsedBasis = basis === null ? undefined : draftVersionSchema.safeParse(basis);
    if (parsedBasis && !parsedBasis.success) throw new UserError("Unbekannter Stand des Entwurfs.");
    return { kind: kind.data, ownerId: ownerId.data, files, basis: parsedBasis?.data };
  })
  .handler(async ({ data, context }) => {
    await pruefeAnhang(context.user.role, data.kind, data.ownerId);
    // „vertrieb“ (#607) nur an den gesperrten Entwurf: uploadInvoiceAttachment reichte an einer eben festgeschriebenen nach
    const nurAnEntwurf = context.user.role === "vertrieb" && data.kind === "rechnung";
    const add = nurAnEntwurf ? addInvoiceAttachment : ACTIONS[data.kind].add;
    const results: { filename: string; id?: string; duplicate?: boolean; error?: string }[] = [];
    // let: Stand des Entwurfs von Datei zu Datei weiterreichen; einmal null, bleibt er es
    let version: string | null | undefined = data.basis;
    for (const file of data.files) {
      // Vor dem Einlesen prüfen, die anderen Dateien laufen trotzdem durch
      if (file.size > MAX_DOCUMENT_SIZE) {
        results.push({ filename: file.name, error: `${file.name}: größer als 20 MB.` });
        continue;
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const { version: next, ...added } = await add(context.user.id, data.ownerId, { bytes, filename: file.name }, version ?? undefined);
        if (version !== undefined) version = next ?? null;
        results.push({ filename: file.name, ...added });
      } catch (error) {
        if (!(error instanceof InvoiceError || error instanceof QuoteError || error instanceof RecurringError)) throw error;
        results.push({ filename: file.name, error: error.message });
      }
    }
    // An eine festgeschriebene Rechnung nachgereicht geht der Anhang gleich ins Dokumentenarchiv (#1859)
    if (data.kind === "rechnung") deliverSoon();
    return { results, version };
  });

export const removeInvoiceAttachmentFn = createServerFn({ method: "POST" })
  .middleware([verkaufMiddleware])
  .validator(
    z
      .object({ kind: attachmentKind, ownerId: z.uuid().optional(), id: z.uuid(), basis: draftVersionSchema.optional() })
      .refine((d) => !ACTIONS[d.kind].owned || d.ownerId, { message: "Beleg fehlt." }),
  )
  .handler(async ({ data, context }) => {
    await pruefeAnhang(context.user.role, data.kind, data.ownerId ?? NO_OWNER);
    const removed = await ACTIONS[data.kind].remove(context.user.id, data.ownerId ?? NO_OWNER, data.id, data.basis);
    return { ok: true, version: removed.version };
  });

/** Standardanhänge für Angebote, für die Einstellungen */
export const getQuoteDefaultAttachments = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => (await listQuoteDefaultAttachments()).map(({ id, filename, size }) => ({ id, filename, size })));

/** Festgeschriebene, wirksame Lieferscheine des Kunden zur Auswahl im Rechnungsentwurf */
export const getInvoiceDeliveryNotes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ contactId: z.uuid() }))
  .handler(({ data }) => deliveryNotesForInvoice(data.contactId));

/** Hängt das PDF eines festgeschriebenen Lieferscheins an den Rechnungsentwurf */
export const attachDeliveryNoteFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ invoiceId: z.uuid(), deliveryNoteId: z.uuid(), basis: draftVersionSchema.optional() }))
  .handler(({ data, context }) => attachDeliveryNoteToInvoice(context.user.id, data.invoiceId, data.deliveryNoteId, data.basis));
