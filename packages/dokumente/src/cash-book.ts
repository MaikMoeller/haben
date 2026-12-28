import {
  ACCOUNTS,
  bwaZeitraumText,
  cashBookRateText,
  cashBookTotals,
  cashBookTotalsByLabel,
  formatDecimal,
  type CashBookReport,
  type CashBookReportEntry,
  type Cents,
} from "@haben/core";
import { formatDate } from "./format.ts";
import { renderBlattPdf } from "./pdf.ts";
import { printableText } from "./printable-text.ts";

/*
 * Kassenbuch als PDF/A-3b (#3363), quer auf A4: Kopf mit Anfangsbestand, Summen und Endbestand, die Zeilen des Zeitraums und
 * am Ende die Summen je Art. Gerechnet wird in @haben/core (cash-book.ts); hier wird nur formatiert, templates/kassenbuch.typ setzt.
 */

const amountText = (cents: Cents) => formatDecimal(cents);

const taxLines = (e: CashBookReportEntry): string[] => {
  if (e.taxes.length > 0) return e.taxes.map((t) => `${cashBookRateText(t.rate)}: ${amountText(t.tax)}`);
  return e.taxNote ? [e.taxNote] : [];
};

/** Nummer von Beleg oder Rechnung, sonst ob in Haben ein Beleg liegt (#3377); einen Beleg auf Papier kennt Haben nicht */
const referenceText = (e: CashBookReportEntry): string => {
  if (e.reference) return printableText(e.reference);
  if (e.evidence === null) return "";
  return e.evidence ? "Beleg in Haben" : "kein Beleg in Haben";
};

const NOTES = [
  "Sortiert nach Datum. Die Nummer folgt der Reihenfolge, in der die Zeilen erfasst wurden. Mit dem Erfassen ist eine Zeile festgeschrieben. „Erfasst am“ ist bei übernommenen Kassenbewegungen der Tag der Übernahme.",
  "Einnahmen und Ausgaben sind alle Bewegungen von Bargeld, auch Einlagen, Entnahmen und Geld von oder zur Bank. Ein Storno steht als Gegenzeile auf der anderen Seite.",
  "Umsatzsteuer ist die im Betrag enthaltene Steuer. Ob sie bei einer Ausgabe als Vorsteuer abziehbar ist, steht am Beleg.",
  "„Kein Beleg in Haben“ heißt: An der Zeile hängt keine Datei. Ein Beleg auf Papier kann trotzdem vorliegen.",
];

/** Druckfertige Texte für templates/kassenbuch.typ */
export function cashBookPdfData(report: CashBookReport) {
  const title = `Kassenbuch ${bwaZeitraumText(report.zeitraum)}`;
  const firma = printableText(report.firma);
  const { income, expense } = cashBookTotals(report.entries);
  return {
    docTitle: firma ? `${title} ${firma}` : title,
    author: firma,
    title,
    firma,
    account: `Kassenkonto ${ACCOUNTS[report.kontenrahmen].kasse} (${report.kontenrahmen})`,
    figures: [
      { label: `Anfangsbestand ${formatDate(report.zeitraum.von)}`, value: amountText(report.opening) },
      { label: "Einnahmen", value: amountText(income) },
      { label: "Ausgaben", value: amountText(expense) },
      { label: `Endbestand ${formatDate(report.zeitraum.bis)}`, value: amountText(report.closing) },
    ],
    // Vor dem Ende des Zeitraums kann noch etwas dazukommen
    preliminary: report.stand <= report.zeitraum.bis ? `Vorläufig, Stand ${formatDate(report.stand)}: Der Zeitraum ist noch nicht zu Ende.` : null,
    columns: ["Nr.", "Datum", "Erfasst am", "Art", "Text", "Beleg oder Rechnung", "Gegenkonto", "Umsatzsteuer", "Einnahme", "Ausgabe", "Bestand"],
    opening: ["", formatDate(report.zeitraum.von), "", "Anfangsbestand", "", "", "", "", "", "", amountText(report.opening)],
    rows: report.entries.map((e) => ({
      number: String(e.number),
      date: formatDate(e.date),
      recordedOn: formatDate(e.recordedOn),
      label: e.label,
      text: [printableText(e.text), ...(e.partner ? [printableText(e.partner)] : []), ...(e.reversed ? ["storniert"] : [])],
      reference: referenceText(e),
      contraAccounts: [...e.contraAccounts],
      taxes: taxLines(e),
      income: e.amount > 0 ? amountText(e.amount) : "",
      expense: e.amount < 0 ? amountText(-e.amount) : "",
      balance: amountText(e.balance),
    })),
    empty: report.entries.length === 0 ? "Keine Bewegungen im Zeitraum." : null,
    total: [
      "",
      formatDate(report.zeitraum.bis),
      "",
      "Summen und Endbestand",
      "",
      "",
      "",
      "",
      amountText(income),
      amountText(expense),
      amountText(report.closing),
    ],
    byLabel: cashBookTotalsByLabel(report.entries).map((t) => [t.label, amountText(t.income), amountText(t.expense)]),
    notes: NOTES,
    created: `Erstellt am ${formatDate(report.stand)}`,
  };
}

export function buildCashBookPdf(report: CashBookReport): Uint8Array {
  return renderBlattPdf("kassenbuch.typ", cashBookPdfData(report), report.stand, "Kassenbuch", {});
}
