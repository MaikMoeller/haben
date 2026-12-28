import { type Cents, formatEuro } from "@haben/core";
import { formatDate } from "./format.ts";
import { renderBlattPdf } from "./pdf.ts";
import { printableText } from "./printable-text.ts";

/*
 * Eigenbeleg zu einer Einlage, Entnahme, Abhebung oder Einzahlung der Kasse als PDF/A-3b (#3377), ein Blatt A4 mit Platz für
 * die Unterschrift; templates/eigenbeleg-kasse.typ setzt. Die Angaben folgen dem Inhalt eines
 * Belegs nach GoBD (BMF vom 28.11.2019), Rz. 77; der Aussteller trägt sich mit Name und Unterschrift ein.
 */

export interface CashVoucher {
  firma: { name: string; strasse: string; plz: string; ort: string };
  /** Laufende Nummer im Kassenbuch */
  number: number;
  date: string;
  recordedOn: string;
  /** Art der Zeile (cashEntryLabel) */
  label: string;
  /** Eingang positiv, Ausgang negativ */
  amount: Cents;
  /** Leer: Auf dem Blatt bleibt eine Zeile zum Ausfüllen */
  reason: string;
  /** Gesellschafter einer Einlage oder Entnahme bei der GbR, leer ohne */
  partner: string;
  /** Tag, an dem der Eigenbeleg erstellt ist */
  stand: string;
}

/** Druckfertige Texte für templates/eigenbeleg-kasse.typ; ein Wert null ist eine Zeile zum Ausfüllen */
export function cashVoucherPdfData(v: CashVoucher) {
  const firma = printableText(v.firma.name.trim());
  const ort = `${v.firma.plz} ${v.firma.ort}`.trim();
  return {
    docTitle: `Eigenbeleg Kasse Nr. ${v.number}${firma ? ` ${firma}` : ""}`,
    author: firma,
    title: "Eigenbeleg",
    company: [firma, printableText(v.firma.strasse.trim()), printableText(ort)].filter((line) => line !== ""),
    rows: [
      { label: "Nummer im Kassenbuch", value: String(v.number) },
      { label: "Datum", value: formatDate(v.date) },
      { label: "Betrag", value: formatEuro(Math.abs(v.amount)) },
      { label: "Art", value: `${v.label} (${v.amount > 0 ? "Geld in die Kasse" : "Geld aus der Kasse"})` },
      ...(v.partner ? [{ label: "Gesellschafter", value: printableText(v.partner) }] : []),
      { label: "Anlass", value: v.reason ? printableText(v.reason) : null },
      { label: "Erfasst am", value: formatDate(v.recordedOn) },
    ],
    signature: ["Ort, Datum", "Name", "Unterschrift"],
    created: `Erstellt am ${formatDate(v.stand)}`,
  };
}

export function buildCashVoucherPdf(voucher: CashVoucher): Uint8Array {
  return renderBlattPdf("eigenbeleg-kasse.typ", cashVoucherPdfData(voucher), voucher.stand, "Eigenbeleg", {});
}
