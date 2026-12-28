import { compactIban, inCents, isValidIban } from "@haben/core";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import type { DocumentKind } from "../../storage.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { belegMitAuslesung } from "./auslesung-merker.ts";
import { belegBetrag } from "./beleg-schema.ts";
import type { Document } from "./documents.ts";
import { ausgeleseneWaehrung } from "./extraction-schema.ts";
import { girocodeLesen } from "./girocode-lesen.ts";
import { LAUT_BELEG, lautBelegAus, lautBelegGelesen } from "./laut-beleg.ts";
import { belegbetrag } from "./steuersatz-lesen.ts";

const gespeichert = z.object({
  name: z.string().min(1).max(140),
  iban: z.string().refine(isValidIban),
  amount: inCents(z.int().positive().max(99_999_999_999)).nullable(),
  text: z.string().max(280),
});

/** Die Datei der Neuerfassung ist dieselbe. Bis zur ersten eigenen Auslesung gilt die letzte des Vorgängers. */
export async function auslesungFuerGirocode(doc: Pick<Document, "extraction" | "replacesDocumentId">, q: Db | Tx = db) {
  if (doc.extraction || !doc.replacesDocumentId) return doc.extraction;
  return (await belegMitAuslesung(doc.replacesDocumentId, q)) ?? null;
}

export function girocodeAus(extraction: Document["extraction"]) {
  return gespeichert.safeParse(extraction?.girocode).data ?? null;
}

/** Nur das leere Gesamt im Entwurf vorbelegen. Keine Buchungsposition, kein Zahlungsempfänger und keine Notiz. */
export async function merkeGirocode(actor: string, id: string, bytes: Uint8Array, art: DocumentKind, seiten?: number) {
  const girocode = await girocodeLesen(bytes, art, seiten);
  if (!girocode) return;
  await withActor(actor, async (tx) => {
    const [doc] = await tx.select().from(schema.documents).where(eq(schema.documents.id, id)).for("update");
    // Inzwischen gebucht oder schon erkannt, etwa als eigene Ausgangsrechnung
    if (!doc || doc.lockedAt || doc.extraction) return;
    // Auch bei unlesbarer Textebene die eigene Firma mit ihrem Konto nicht als Empfänger vorschlagen.
    const firma = await loadCompany(tx);
    // Wie girocodePayload auch geschützte und aufeinanderfolgende Leerzeichen zusammenfassen.
    const name = (wert: string) => wert.trim().replace(/\s+/g, " ");
    if (compactIban(firma.iban) === girocode.iban && [firma.name, firma.kontoinhaber].some((eigen) => name(eigen) === name(girocode.name))) return;
    const betrag = doc.statedGross === null && doc.currency === "EUR" && !doc.gross && !doc.extractedBy ? belegBetrag(girocode.amount) : null;
    const extraction = betrag === null ? { girocode } : { girocode, [LAUT_BELEG]: lautBelegAus({ statedGross: betrag, amounts: [] }) };
    await tx
      .update(schema.documents)
      .set({ extraction, statedGross: doc.statedGross ?? betrag, updatedAt: new Date() })
      .where(eq(schema.documents.id, id));
  });
}

/** Gegen die Auslesung sowie das gespeicherte Gesamt prüfen, auch nach Korrekturen von Hand. */
export async function girocodeVorschlag(doc: Document) {
  const quelle = await auslesungFuerGirocode(doc);
  const code = girocodeAus(quelle);
  if (!code) return null;
  const gelesen = quelle?.lieferantIban;
  const iban = typeof gelesen === "string" ? compactIban(gelesen) : "";
  const gesamt = lautBelegGelesen(quelle)?.gesamt;
  // Auch nach einer Korrektur kann allein die ursprüngliche KI-Auslesung widersprechen, etwa 119 USD statt 119 EUR.
  const waehrung = typeof quelle?.waehrung === "string" ? ausgeleseneWaehrung(quelle.waehrung) : "";
  const waehrungLesbar = /^[A-Z]{3}$/.test(waehrung);
  const auslesungWeichtAb = code.amount !== null && gesamt != null && (gesamt !== code.amount || (waehrungLesbar && waehrung !== "EUR"));
  const kiBetrag = auslesungWeichtAb && waehrungLesbar ? belegbetrag(waehrung)(gesamt) : null;
  const andererBetrag =
    auslesungWeichtAb ||
    (code.amount !== null && (doc.currency !== "EUR" || [doc.statedGross, doc.gross || null].some((wert) => wert != null && wert !== code.amount)));
  return { ...code, andereIban: iban && iban !== code.iban ? iban : null, andererBetrag, kiBetrag };
}
