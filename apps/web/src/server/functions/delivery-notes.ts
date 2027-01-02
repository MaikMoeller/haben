import { notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { land } from "../../lib/land.ts";
import { authMiddleware } from "../middleware.ts";
import {
  billableDeliveryNotes,
  billingState,
  cancelDeliveryNote,
  correctDeliveryNote,
  createDeliveryNoteDraft,
  createFreeDeliveryNoteDraft,
  createInvoiceDeliveryNoteDraft,
  deleteDeliveryNoteDraft,
  deliveryNoteCount,
  deliveryNoteDraftSchema,
  deliveryNoteNumberNeedsCustomer,
  deliveryNotePreview,
  deliveryNotePreviewSchema,
  deliveryNotesToInvoice,
  finalizeDeliveryNote,
  freeDeliveryNoteDraftSchema,
  getDeliveryNote,
  getOrderConfirmation,
  invoicesOfNotes,
  listAllDeliveryNotes,
  updateDeliveryNoteDraft,
  updateFreeDeliveryNoteDraft,
  withDraftVersion,
} from "../modules/rechnungen/index.ts";
import {
  activeUnitLabels,
  articleOptions,
  getContact,
  listArticles,
  listTextBlocks,
  listCustomerChoicesWithDelivery,
  listUnits,
} from "../modules/stammdaten/index.ts";
import { LIEFERSCHEINE_JE_RECHNUNG } from "../../lib/lieferscheine-abrechnen.ts";
import { LIEFERSCHEINFILTER } from "../../lib/verkaufslisten.ts";
import { db } from "../db/index.ts";
import { today } from "../today.ts";
import { detailId, draftVersionSchema, verkaufslisteSchema } from "./schemas.ts";

/** Lieferscheine zur Auftragsbestätigung (#2479) und frei ohne sie (#390) */

const PAGE_SIZE = 50;

/** Alle Lieferscheine unter Verkauf (#2927), wie die Liste der Auftragsbestätigungen */
export const getDeliveryNoteList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(verkaufslisteSchema.extend({ status: z.enum(LIEFERSCHEINFILTER).optional() }))
  .handler(async ({ data: { page, ...filter } }) => {
    const [list, unfilteredTotal] = await Promise.all([
      listAllDeliveryNotes({ ...filter, limit: PAGE_SIZE, offset: ((page ?? 1) - 1) * PAGE_SIZE }),
      deliveryNoteCount(),
    ]);
    return { ...list, unfilteredTotal };
  });

export const getDeliveryNoteDetail = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(detailId)
  .handler(async ({ data }) => {
    const { version, result: note } = await withDraftVersion("lieferschein", data, () => getDeliveryNote(data));
    if (!note) throw notFound();
    // Im Entwurf stehen die gespeicherten Lieferanschriften des Kunden zur Wahl (#913)
    const confirmation = note.confirmation ? await getOrderConfirmation(note.confirmation.id) : null;
    const contactId = note.status !== "draft" ? null : note.confirmation ? confirmation?.contactId : note.contactId;
    const contact = contactId ? await getContact(contactId) : null;
    return {
      ...note,
      /** Auftragsbestätigung storniert (#4707): Nach dem Storno des Lieferscheins gibt es keinen neuen zu ihr */
      confirmationCancelled: Boolean(confirmation?.cancelledOn),
      /** Stand des Entwurfs fürs Festschreiben (draft-version.ts) */
      version: note.status === "draft" ? version : null,
      lieferanschriften: contact?.contact.lieferanschriften ?? [],
      /** Rechnung oder Entwurf, der ihn abrechnet (#3546); solange es sie gibt, lässt er sich nicht stornieren oder ersetzen */
      billedOn: (await invoicesOfNotes(db, [data])).get(data) ?? null,
      billing: note.status === "final" ? await billingState(data) : null,
      // Auch für einen archivierten Kunden des freien Entwurfs, der in der Auswahl fehlt
      customerLand: contact?.contact.land ?? land.inland,
      // Kunde des Entwurfs, auch zur Auftragsbestätigung: Seine Textbausteine stehen in Kopf- und Fußtext zuerst
      customerContactId: contactId ?? null,
      freeChoices: note.status === "draft" && !note.confirmation ? await freeDraftChoices() : null,
      // Bausteine für Kopf- und Fußtext des Entwurfs
      textBlocks: note.status === "draft" ? (await listTextBlocks()).map(({ id, name, kind, text, contactId }) => ({ id, name, kind, text, contactId })) : [],
    };
  });

/**
 * Was der Entwurf eines freien Lieferscheins (#390) zur Wahl braucht: Kunden mit Land und gespeicherten Lieferanschriften
 * (beim Wählen gilt deren Vorgabe, #913), Einheiten und Artikel. `recipientNeedsContact`: Mit {KUNDENNR} im Nummernformat
 * ließe sich ein Empfänger ohne Kontakt nicht festschreiben
 */
async function freeDraftChoices() {
  const [contacts, units, articles, recipientNeedsContact] = await Promise.all([
    listCustomerChoicesWithDelivery(),
    listUnits(),
    listArticles(),
    deliveryNoteNumberNeedsCustomer(),
  ]);
  return { contacts, units: activeUnitLabels(units), articles: articleOptions(articles), recipientNeedsContact };
}

/** Offene Lieferscheine aller Kunden für „Rechnung aus Lieferscheinen“ (#3546) */
export const getBillableDeliveryNotes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(() => billableDeliveryNotes());

/** Rechnungsentwurf aus festgeschriebenen Lieferscheinen eines Kunden (#3546) */
export const billDeliveryNotes = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.array(z.uuid()).min(1).max(LIEFERSCHEINE_JE_RECHNUNG))
  .handler(async ({ data, context }) => ({ id: (await deliveryNotesToInvoice(context.user.id, data, today())).id }));

/** Neuer freier Lieferschein ohne Auftragsbestätigung (#390) */
export const newFreeDeliveryNote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(({ context }) => createFreeDeliveryNoteDraft(context.user.id, today()));

/** Lieferschein aus der festgeschriebenen Rechnung (#390), als freier Entwurf mit ihren Positionen */
export const newInvoiceDeliveryNote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.uuid())
  .handler(({ data, context }) => createInvoiceDeliveryNoteDraft(context.user.id, data, today()));

export const saveFreeDeliveryNote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid(), draft: freeDeliveryNoteDraftSchema, basis: draftVersionSchema.optional() }))
  .handler(async ({ data, context }) => {
    return updateFreeDeliveryNoteDraft(context.user.id, data.id, data.draft, data.basis);
  });

export const newDeliveryNote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.uuid())
  .handler(({ data, context }) => createDeliveryNoteDraft(context.user.id, data, today()));

export const saveDeliveryNote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  // basis: nur beim Speichern direkt vor dem Festschreiben (draft-version.ts)
  .validator(z.object({ id: z.uuid(), draft: deliveryNoteDraftSchema, basis: draftVersionSchema.optional() }))
  .handler(async ({ data, context }) => {
    return updateDeliveryNoteDraft(context.user.id, data.id, data.draft, data.basis);
  });

export const removeDeliveryNote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.uuid())
  .handler(async ({ data, context }) => {
    await deleteDeliveryNoteDraft(context.user.id, data);
    return { ok: true };
  });

/** Blatt aus dem ungespeicherten Entwurf für die Vorschau neben dem Formular (#3119) */
export const renderDeliveryNotePreview = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(deliveryNotePreviewSchema)
  .handler(({ data }) => deliveryNotePreview(data));

/** Festschreiben des Stands, den das Speichern davor zurückgegeben hat (draft-version.ts) */
export const finalizeDeliveryNoteDraft = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid(), version: draftVersionSchema }))
  .handler(({ data, context }) => finalizeDeliveryNote(context.user.id, data.id, data.version));

/** Storno eines festgeschriebenen Lieferscheins (#2711) */
export const cancelDeliveryNoteFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.uuid())
  .handler(({ data, context }) => cancelDeliveryNote(context.user.id, data, today()));

/** Korrektur eines festgeschriebenen Lieferscheins (#2711): öffnet den Entwurf, der ihn ersetzt */
export const correctDeliveryNoteFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.uuid())
  .handler(({ data, context }) => correctDeliveryNote(context.user.id, data, today()));
