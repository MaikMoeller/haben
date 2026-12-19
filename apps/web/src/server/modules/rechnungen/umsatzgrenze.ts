import { outgoingTaxClassification, type Cents } from "@haben/core";
import type { UmsatzgrenzeBestaetigung } from "../../../lib/kleinunternehmer.ts";
import type { Tx } from "../../db/index.ts";
import { today } from "../../today.ts";
import type { Invoice } from "./invoices.ts";
import { InvoiceError } from "./invoice-error.ts";
import { kalenderjahrZeitraum, kalenderjahr } from "@haben/core";

export class UmsatzgrenzeError extends InvoiceError {
  constructor(
    readonly umsatz: Cents,
    readonly rechnung: Cents,
    readonly grenze: Cents,
    readonly vorjahresumsatz?: Cents,
  ) {
    super(
      vorjahresumsatz === undefined
        ? "Bei Zahlung dieser Rechnung könnte die Kleinunternehmergrenze überschritten werden. Prüfe den Umsatz und schreibe die Rechnung von Hand fest."
        : "Der erfasste Vorjahresumsatz liegt über der Kleinunternehmergrenze. Prüfe die Besteuerung und schreibe die Rechnung von Hand fest.",
    );
  }
}

/** Vereinnahmter Umsatz für die Rückfrage, wie ihn `auswertungen` rechnet (`kleinunternehmerStand`) */
export type UmsatzStand = (
  heute: string,
  foundedOn: string | null,
  tx: Tx,
) => Promise<{ aktuell: { netto: number }; vorjahr: { netto: number }; jahresgrenze: number; vorjahresgrenzeUeberschritten: boolean }>;

/**
 * Für Storno und Korrektur: Sie sind keine Rechnung (`kind` „rechnung“), die Rückfrage entfällt dort, der Umsatz wird
 * nie gefragt.
 */
export const OHNE_UMSATZSTAND: UmsatzStand = () => {
  throw new Error("Storno und Korrektur fragen den vereinnahmten Umsatz nicht ab.");
};

/**
 * Rückfrage anhand des vereinnahmten Umsatzes und des Netto-Rechnungsbetrags. Den Umsatz rechnet `auswertungen` aus der
 * EÜR des Journals, die selbst `rechnungen` braucht (#1108); wer festschreibt, übergibt deshalb `umsatzStand`
 * (`kleinunternehmerStand`), statt dass `rechnungen` ihn importiert. Ist die Firma heute regelbesteuert, entfällt die
 * Rückfrage: Eine Rechnung nach § 19 rechnet dann eine Leistung aus einem Jahr vor dem Wechsel ab (#2014,
 * `kleinunternehmerFuerLeistungstag`; geprüft vor diesem Aufruf). Der Verkauf eines Gegenstands aus dem Anlagevermögen
 * zählt nicht zum Gesamtumsatz (§ 19 Abs. 2 Satz 2 UStG, #3185): Sein Betrag fließt nicht in die Grenze ein.
 */
export async function pruefeUmsatzgrenze(
  tx: Tx,
  invoice: Pick<Invoice, "kind" | "issueDate" | "taxTreatment" | "taxDetails">,
  rechnung: number,
  firma: { foundedOn: string | null; kleinunternehmer: boolean },
  umsatzStand: UmsatzStand,
  bestaetigt?: UmsatzgrenzeBestaetigung,
): Promise<void> {
  if (invoice.kind !== "rechnung" || invoice.taxTreatment !== "kleinunternehmer" || rechnung <= 0 || !firma.kleinunternehmer) return;
  const heute = today();
  if (invoice.issueDate > kalenderjahrZeitraum(kalenderjahr(heute)).bis) return;

  const { aktuell, vorjahr, jahresgrenze, vorjahresgrenzeUeberschritten } = await umsatzStand(heute, firma.foundedOn, tx);
  // Ein Verkauf aus dem Anlagevermögen zählt nicht zum Gesamtumsatz, wie in der Summe des vereinnahmten Umsatzes; die
  // Rückfrage zum Vorjahr hängt nicht an dieser Rechnung und bleibt
  const zaehltZurGrenze = outgoingTaxClassification(invoice.taxTreatment, invoice.taxDetails).kind === "asset_disposal" ? 0 : rechnung;
  if (!vorjahresgrenzeUeberschritten && aktuell.netto + zaehltZurGrenze <= jahresgrenze) return;
  const vorjahresumsatz = vorjahresgrenzeUeberschritten ? vorjahr.netto : undefined;
  if (
    bestaetigt?.umsatz === aktuell.netto &&
    bestaetigt.rechnung === zaehltZurGrenze &&
    bestaetigt.grenze === jahresgrenze &&
    bestaetigt.vorjahresumsatz === vorjahresumsatz
  )
    return;
  throw new UmsatzgrenzeError(aktuell.netto, zaehltZurGrenze, jahresgrenze, vorjahresumsatz);
}
