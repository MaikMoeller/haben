import type { TaxCode } from "@haben/core";
import { and, eq, isNull, sql } from "drizzle-orm";
import { schema, type Tx } from "../../db/index.ts";
import { today } from "../../today.ts";
import { post } from "../buchhaltung/index.ts";
import { ZWISCHENKONTEN } from "./vorsteuer-anteile.ts";
import { kalenderjahr } from "@haben/core";
import { jahrDesTages } from "../stammdaten/index.ts";

/*
 * Freigaben im Journal (sourceType „freigabe“): die Umbuchung geparkter Steuer zur Ausführung, für die Vorsteuer aus einem
 * Leistungszeitraum (#693, vorsteuer-freigabe.ts) und die Steuer nach § 13b (#2181, steuer13b-freigabe.ts). Hier steht,
 * was beide gleich machen: finden, umkehren, ob das Jahr noch offen ist und ob ihr Tag schon gebucht werden darf.
 */

/** Buchhaltungsrahmen, wie `post` ihn erwartet (Kontenrahmen und Rechtsform der Firma) */
export type Books = Parameters<typeof post>[1];

/** Freigaben eines Tages, an dem sich nicht buchen lässt, überspringt der Aufrufer; ihr Teil geht auf den nächsten */
export type Gesperrt = (tag: string) => Promise<boolean>;

// Kalenderjahr: Umsatzsteuer
/**
 * Liegt der Tag in einem späteren Jahr als heute (#2201)? Dann bucht Haben die Freigabe noch nicht, sondern der stündliche
 * Lauf an ihrem Tag (freigabe-faellig.ts): Eine Buchung im neuen Jahr sperrte sonst schon vor dem Jahreswechsel
 * Kontenrahmen und Versteuerung (settings-guard.ts, drizzle/0065), und nach einem Wechsel stünde sie im alten Rahmen.
 * Im laufenden Jahr bleibt es beim Buchen zum Tag der Ausführung, auch wenn er noch kommt. Nur für Freigaben zur
 * Ausführung: Eine Freigabe am Tag eines Ereignisses (Zahlung, Aufhebung, Rechnungsdatum nach Vorkasse) steht im selben
 * Jahr wie das Ereignis selbst und wird gebucht.
 */
export const spaeteresJahr = (tag: string): boolean => kalenderjahr(tag) > kalenderjahr(today());

/** Freigaben des Belegs, die noch stehen: nicht storniert und ohne Gegenbuchung */
export async function offeneFreigaben(tx: Tx, documentId: string) {
  return await tx
    .select({
      id: schema.journalEntries.id,
      date: schema.journalEntries.date,
      description: schema.journalEntries.description,
      kontenrahmen: schema.journalEntries.kontenrahmen,
    })
    .from(schema.journalEntries)
    .where(
      and(
        eq(schema.journalEntries.sourceType, "freigabe"),
        eq(schema.journalEntries.sourceId, documentId),
        isNull(schema.journalEntries.reversesId),
        sql`not exists (select 1 from journal_entries r where r.reverses_id = ${schema.journalEntries.id})`,
      ),
    );
}

/**
 * Dreht eine einzelne Freigabe mit ihren Zeilen um, am übergebenen Tag. Die Bemessungsgrundlage trägt ihr Vorzeichen
 * selbst (#542) und dreht sich mit, wie in reverseLines: an der Umsatzsteuer § 13b (#2181) zählt sie in Kz 46, ohne den
 * Wechsel stünde die Bemessungsgrundlage nach einem Storno doppelt statt null in der Voranmeldung. Am Zwischenkonto der
 * Vorsteuer (#693) bleibt sie wie gebucht: Dort liest zwischenkontoSaldo sie nach der Seite der Zeile, nicht nach ihrem
 * Vorzeichen, und keine Kennzahl zählt sie.
 */
export async function freigabeUmkehren(
  tx: Tx,
  books: Books,
  documentId: string,
  freigabe: { id: string; description: string | null; date: string },
  am: string,
): Promise<void> {
  const zeilen = await tx
    .select({
      account: schema.journalLines.account,
      debit: schema.journalLines.debit,
      credit: schema.journalLines.credit,
      taxCode: schema.journalLines.taxCode,
      basis: schema.journalLines.basis,
      kost1: schema.journalLines.kost1,
      euerGruppierung: schema.journalLines.euerGruppierung,
    })
    .from(schema.journalLines)
    .where(eq(schema.journalLines.entryId, freigabe.id));
  await post(tx, books, {
    date: am,
    description: `Storno: ${freigabe.description ?? "Vorsteuer aus Leistungszeitraum"}`,
    sourceType: "freigabe",
    sourceId: documentId,
    reversesId: freigabe.id,
    lines: zeilen.map((l) => ({
      account: l.account,
      debit: l.credit,
      credit: l.debit,
      taxCode: l.taxCode as TaxCode | null,
      basis: l.basis == null || ZWISCHENKONTEN.includes(l.account) ? l.basis : -l.basis,
      // Die Gegenbuchung trägt dieselben KOST1 und Gruppen (#484), sonst blieben sie auf dem Zwischenkonto stehen
      kost1: l.kost1,
      euerGruppierung: l.euerGruppierung,
    })),
  });
}

/**
 * Ist das Jahr des Tages abgeschlossen? Dann bucht Haben dort nichts mehr; die Steuer bleibt lieber beim Ausgleich mit
 * der Zahlung, statt die Buchung des Belegs scheitern zu lassen.
 */
export async function jahrGeschlossen(tx: Tx, tag: string): Promise<boolean> {
  const [geschlossen] = await tx
    .select({ year: schema.yearClosings.year })
    .from(schema.yearClosings)
    .where(eq(schema.yearClosings.year, await jahrDesTages(tag, tx)));
  return geschlossen !== undefined;
}
