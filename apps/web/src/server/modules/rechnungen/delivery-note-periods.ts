import {
  filingPeriodOfMonth,
  frequencyAt,
  kalenderjahr,
  type KleinunternehmerStand,
  kleinunternehmerFuerLeistungstag,
  monthOfDate,
  periodLabel,
} from "@haben/core";
import type { Tx } from "../../db/index.ts";
import { kleinunternehmerStand, loadFrequencies, versteuerungForYear } from "../stammdaten/index.ts";
import type { BillingNote } from "./delivery-note-billable.ts";
import { InvoiceError } from "./invoice-error.ts";

/**
 * Eine Rechnung hat eine Umsatzsteuer: Was vor einem Wechsel geliefert ist, fällt weiter unter die alte Regelung (Abschn. 19.7
 * Abs. 1 Satz 1 und Abs. 5 Satz 1 UStAE), also gehört es nicht mit einer Lieferung danach auf dieselbe Rechnung.
 */
function assertSameScheme(stand: KleinunternehmerStand, notes: BillingNote[]): void {
  const schemes = notes.map((note) => kleinunternehmerFuerLeistungstag(stand, note.document.deliveryDate));
  const other = schemes.findIndex((scheme) => scheme !== schemes[0]);
  if (other < 0) return;
  throw new InvoiceError(
    `Die Lieferscheine ${notes[0]!.number} und ${notes[other]!.number} fallen nach dem Lieferdatum nur teilweise unter § 19 UStG (Kleinunternehmer). Rechne sie getrennt ab.`,
  );
}

/**
 * Bei Soll entsteht die Steuer mit Ablauf des Voranmeldungszeitraums, in dem geliefert wurde (§ 13 Abs. 1 Nr. 1 Buchst. a
 * Satz 1 UStG); eine Rechnung zählt aber ganz in dem ihres letzten Lieferdatums. Ohne Voranmeldung (befreit) kommt es nur
 * auf das Jahr der Erklärung an, als Kleinunternehmer auf nichts davon (§ 18 Abs. 1 Satz 1, § 19 Abs. 1 Satz 2 UStG).
 * `notes` sind nach Lieferdatum sortiert.
 */
export async function assertSamePeriod(tx: Tx, notes: BillingNote[]): Promise<void> {
  const stand = await kleinunternehmerStand(tx);
  assertSameScheme(stand, notes);
  if (kleinunternehmerFuerLeistungstag(stand, notes[0]!.document.deliveryDate)) return;
  const dates = notes.map((note) => note.document.deliveryDate);
  const years = [...new Set(dates.map((date) => kalenderjahr(date)))];
  const modes = await Promise.all(years.map((year) => versteuerungForYear(year, tx)));
  if (!modes.includes("soll")) return;
  const frequencies = await loadFrequencies(tx);
  const periods = dates.map((date) => {
    const month = monthOfDate(date);
    const period = filingPeriodOfMonth(month, frequencyAt(frequencies, month));
    return period ? periodLabel(period) : String(month.year);
  });
  const other = periods.findIndex((period) => period !== periods[0]);
  if (other < 0) return;
  throw new InvoiceError(
    `Die Lieferscheine ${notes[0]!.number} und ${notes[other]!.number} gehören bei Soll-Versteuerung in verschiedene Voranmeldungszeiträume (${periods[0]} und ${periods[other]}). Rechne sie getrennt ab.`,
  );
}
