import {
  DELIVERY_NOTE_FOOTER_MAX,
  DELIVERY_NOTE_INTRO_MAX,
  inMillis,
  invoiceLineInputSchema,
  ITEM_NUMBER_MAX,
  LINE_DESCRIPTION_MAX,
  LINE_DETAIL_MAX,
  LINE_QUANTITY_MAX,
} from "@haben/core";
import type { Buyer, DeliveryAddress } from "@haben/dokumente";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { datumImBereich } from "../../../lib/jahre.ts";
import { withActor } from "../../db/actor.ts";
import { schema, type Db, type Tx } from "../../db/index.ts";
import type { DeliveryNoteLineRef } from "../../db/schema.ts";
import { assertKnownUnit, deliveryAddressSchema, loadCompany, standardTexte, UnitError } from "../stammdaten/index.ts";
import { DeliveryNoteError } from "./delivery-note-error.ts";
import { vorhandenZurReferenz } from "./delivery-note-reference.ts";
import type { ExternalReference } from "./external-reference.ts";
import { buyerFrom, draftSeller } from "./invoice-document.ts";
import { deliveryNoteContent, orderReferencesOf } from "./order-documents.ts";

/*
 * Freier Lieferschein ohne Auftragsbestätigung (#390), etwa für ein Demo- oder Leihgerät. Der Entwurf trägt Empfänger
 * und Positionen selbst: einen Kontakt oder einen eingetippten Empfänger, der nur in diesem Beleg steht, und Positionen
 * mit Bezeichnung, Menge und Einheit, ohne Preise. Nummer, Festschreiben, Storno und Korrektur wie beim Lieferschein zur
 * Bestätigung (delivery-notes.ts); einen Abgleich gelieferter Mengen gibt es ohne Bestätigung nicht.
 *
 * Aus einer festgeschriebenen Rechnung entsteht derselbe Entwurf mit ihren Positionen ohne Preise, ihrem Kunden und
 * ihrer Lieferanschrift; `invoiceId` hält den Bezug, das PDF nennt „zur Rechnung …“. Mehrere je Rechnung sind erlaubt.
 */

export const date = datumImBereich();

/**
 * Bezeichnung, Menge und Einheit mit den Grenzen und Meldungen der Rechnungsposition; Beschreibung und Artikelnummer wie
 * im Entwurf der Rechnung, hier optional. Mindestens ein Tausendstel: Eine Position ohne Menge stünde nicht auf dem
 * Lieferschein und fiele still weg
 */
const freeLineSchema = z.strictObject({
  description: invoiceLineInputSchema.shape.description,
  detail: z.string().trim().max(LINE_DETAIL_MAX).optional(),
  itemNumber: z.string().trim().max(ITEM_NUMBER_MAX, `Artikelnummer höchstens ${ITEM_NUMBER_MAX} Zeichen`).optional(),
  quantity: inMillis(z.number().int().min(1).max(LINE_QUANTITY_MAX)).describe("Menge in Tausendsteln: 1 Stück = 1000"),
  unit: invoiceLineInputSchema.shape.unit,
  /** Gliederung aus der Rechnung; die Oberfläche reicht sie unverändert durch */
  heading: z.string().trim().max(LINE_DESCRIPTION_MAX).optional(),
  textAfter: z.string().trim().max(LINE_DETAIL_MAX, `Textzeile höchstens ${LINE_DETAIL_MAX} Zeichen`).optional(),
  subtotalAfter: z.boolean().optional(),
});

export const freeDeliveryNoteDraftSchema = z
  .strictObject({
    issueDate: date,
    deliveryDate: date,
    /** Kopftext über den Positionen; fehlt = bleibt, neu der Standard-Textbaustein */
    intro: z.string().max(DELIVERY_NOTE_INTRO_MAX).optional(),
    note: z.string().max(DELIVERY_NOTE_FOOTER_MAX),
    /** null = die des Empfängers */
    deliveryAddress: deliveryAddressSchema.nullable(),
    /** Kunde aus den Kontakten oder `recipient`; beide null, solange noch keiner gewählt ist */
    contactId: z.uuid().nullable(),
    recipient: deliveryAddressSchema.nullable(),
    lines: z.array(freeLineSchema).max(500),
  })
  .refine((input) => input.contactId === null || input.recipient === null, {
    message: "Entweder einen Kontakt wählen oder einen Empfänger ohne Kontakt angeben.",
    path: ["recipient"],
  });
export type FreeDeliveryNoteDraftInput = z.input<typeof freeDeliveryNoteDraftSchema>;

/** Positionen in der Form des Entwurfs, `position` laufend ab 1; eine unbekannte Einheit lehnt sie mit ihren Feldern ab */
export async function freeLines(q: Db | Tx, lines: Omit<Parameters<typeof freeLine>[0], "position">[]): Promise<DeliveryNoteLineRef[]> {
  for (const unit of new Set(lines.map((line) => line.unit))) {
    try {
      await assertKnownUnit(unit, q);
    } catch (error) {
      if (!(error instanceof UnitError)) throw error;
      const felder = lines.flatMap((line, i) => (line.unit === unit ? [`lines.${i}.unit`] : []));
      throw new DeliveryNoteError(error.message, { felder, cause: error });
    }
  }
  return lines.map((line, i) => freeLine({ ...line, position: i + 1 }));
}

/** Eine Position ohne leere Felder; auch für die Korrektur aus dem gespeicherten Dokument */
export function freeLine(line: {
  position: number;
  description: string;
  detail?: string;
  itemNumber?: string;
  quantity: number;
  unit: string;
  heading?: string;
  textAfter?: string | null;
  subtotalAfter?: boolean;
}) {
  return {
    position: line.position,
    description: line.description,
    quantity: line.quantity,
    unit: line.unit,
    ...(line.detail ? { detail: line.detail } : {}),
    ...(line.itemNumber ? { itemNumber: line.itemNumber } : {}),
    ...(line.heading ? { heading: line.heading } : {}),
    ...(line.textAfter ? { textAfter: line.textAfter } : {}),
    ...(line.subtotalAfter ? { subtotalAfter: true } : {}),
  } satisfies DeliveryNoteLineRef;
}

/** Käufer eines Belegs als eingetippter Empfänger, wenn er keinen Kontakt hat */
export const recipientFrom = (buyer: Buyer): DeliveryAddress => ({
  name: buyer.name,
  ...(buyer.adresszusatz ? { adresszusatz: buyer.adresszusatz } : {}),
  strasse: buyer.strasse,
  plz: buyer.plz,
  ort: buyer.ort,
  land: buyer.land,
});

/** Festgeschriebene Rechnung, aus der ein Lieferschein entsteht; Stornos, Korrekturen und Gutschriften liefern nichts */
async function finalInvoiceOf(q: Db | Tx, id: string) {
  const [invoice] = await q.select().from(schema.invoices).where(eq(schema.invoices.id, id));
  if (invoice?.status !== "final" || invoice.kind !== "rechnung" || !invoice.number || !invoice.buyer || !invoice.seller) {
    throw new DeliveryNoteError("Lieferscheine gibt es nur zu festgeschriebenen Rechnungen.", { felder: ["invoiceId"] });
  }
  return { ...invoice, number: invoice.number, buyer: invoice.buyer, seller: invoice.seller };
}

/** Angaben statt derer der Rechnung (REST-API, #3646); fehlt eine, gilt die der Rechnung */
export interface NewInvoiceDeliveryNote {
  issueDate?: string;
  deliveryDate?: string;
  intro?: string;
  note?: string;
  /** fehlt = die der Rechnung, null = die des Kunden */
  deliveryAddress?: z.output<typeof deliveryAddressSchema> | null;
  lines?: z.output<typeof freeLineSchema>[];
}

/**
 * Entwurf aus der Rechnung: ihre Positionen ohne Abzüge einer Schlussrechnung, ihr Kunde (sonst der Käufer als
 * eingetippter Empfänger), ihre Lieferanschrift, geliefert am Ende ihres Leistungszeitraums (#1865). Mit externer
 * Referenz (REST-API) liefert ein zweiter Aufruf den vorhandenen Lieferschein.
 */
export async function createInvoiceDeliveryNoteDraft(
  actor: string,
  invoiceId: string,
  today: string,
  input: NewInvoiceDeliveryNote = {},
  reference?: ExternalReference,
): Promise<{ id: string; created: boolean }> {
  return withActor(actor, async (tx) => {
    const existing = await vorhandenZurReferenz(tx, reference);
    if (existing) return { id: existing, created: false };
    const invoice = await finalInvoiceOf(tx, invoiceId);
    const lines =
      input.lines ??
      (await tx.select().from(schema.invoiceLines).where(eq(schema.invoiceLines.invoiceId, invoiceId)).orderBy(asc(schema.invoiceLines.position))).filter(
        (line) => !line.deductionOf,
      );
    const { kopf, fuss } = await standardTexte("lieferschein", invoice.seller.profil?.id, tx);
    const [row] = await tx
      .insert(schema.deliveryNoteDrafts)
      .values({
        invoiceId,
        ...(invoice.contactId ? { contactId: invoice.contactId } : { recipient: recipientFrom(invoice.buyer) }),
        issueDate: input.issueDate ?? today,
        deliveryDate: input.deliveryDate ?? invoice.serviceTo ?? invoice.serviceFrom ?? invoice.issueDate,
        intro: input.intro ?? kopf,
        note: input.note ?? fuss,
        deliveryAddress: input.deliveryAddress === undefined ? invoice.deliveryAddress : input.deliveryAddress,
        lines: await freeLines(tx, lines),
        ...(reference ?? {}),
      })
      .returning({ id: schema.deliveryNoteDrafts.id });
    return { id: row!.id, created: true };
  });
}

type Draft = typeof schema.deliveryNoteDrafts.$inferSelect;

/** Empfänger des freien Entwurfs als Käufer: der Kontakt von heute oder der eingetippte; null, solange keiner gewählt ist */
async function recipientOf(q: Db | Tx, draft: Draft): Promise<{ buyer: Buyer; language: "de" | "en" } | null> {
  if (draft.contactId) {
    const [contact] = await q.select().from(schema.contacts).where(eq(schema.contacts.id, draft.contactId));
    if (!contact) throw new DeliveryNoteError("Kontakt nicht gefunden.");
    return { buyer: buyerFrom(contact), language: contact.language };
  }
  return draft.recipient ? { buyer: draft.recipient, language: "de" } : null;
}

/** Inhalt des freien Lieferscheins aus dem Entwurf, ohne Positionen mit Menge 0; null ohne Empfänger */
export async function freeDraftContent(q: Db | Tx, draft: Draft) {
  const recipient = await recipientOf(q, draft);
  if (!recipient) return null;
  const lines = draft.lines.filter((line) => line.quantity > 0);
  // Aus der Rechnung: ihre Nummer als Bezug, Sprache, Gliederung, Leistungsbeginn und Bestellnummer wie auf ihr
  const invoice = draft.invoiceId ? await finalInvoiceOf(q, draft.invoiceId) : null;
  return deliveryNoteContent(
    q,
    invoice ? "rechnung" : null,
    {
      ...(invoice ? { number: invoice.number, issueDate: invoice.issueDate } : {}),
      date: draft.issueDate,
      deliveryDate: draft.deliveryDate,
      serviceFrom: invoice?.serviceFrom ?? null,
      serviceTo: invoice?.serviceTo ?? null,
      // Aus der Rechnung wie auf ihr, nur Name und Anschrift von heute (deliveryNoteContent)
      // Ohne Rechnung mit Gestaltung und Zahlungskonto des Standardprofils (#245)
      seller: invoice?.seller ?? (await draftSeller(q, await loadCompany(q), { bankverbindungId: null })),
      // Beim Kunden der Rechnung ihr Käufer mit Ansprechpartner (#424), Name und Anschrift von heute (deliveryNoteContent)
      buyer: draft.contactId && invoice?.contactId === draft.contactId ? invoice.buyer : recipient.buyer,
      contactId: draft.contactId,
      language: invoice?.language ?? recipient.language,
      groupedNumbering: invoice?.groupedNumbering ?? false,
      references: invoice ? orderReferencesOf(invoice) : {},
      deliveryAddress: draft.deliveryAddress,
      lines: lines.map((line) => ({
        description: line.description ?? "",
        detail: line.detail ?? "",
        itemNumber: line.itemNumber ?? "",
        quantity: line.quantity,
        unit: line.unit ?? "",
        heading: line.heading ?? "",
        textAfter: line.textAfter ?? "",
        subtotalAfter: line.subtotalAfter ?? false,
      })),
    },
    draft,
  );
}
