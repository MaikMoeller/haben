import {
  type Belegart,
  belegartWorte,
  computeInvoice,
  correctionCalculation,
  formatEuro,
  formatRate,
  type InvoiceDocumentType,
  TAX_TREATMENTS,
  type PriceMode,
  type TaxBreakdown,
  type TaxTreatment,
  mitRundung,
  rundungsProblem,
} from "@haben/core";
import type { IncomingInvoice } from "@haben/dokumente";
import { formatDate } from "../../../lib/format.ts";
import { TREATMENTS_OF_CATEGORY } from "./fremdrechnung-kategorien.ts";
import { isCancellation } from "./fremdstorno-pruefung.ts";
import type { RebuiltInvoice } from "./positionen-nachbilden.ts";

/*
 * Prüfung der E-Rechnung einer Rechnungskorrektur aus dem Fremdsystem zu einer übernommenen Rechnung (#3108), ohne Datenbank.
 * Bezug ist die vorausgegangene Rechnung BG-3 (BT-25, BT-26) nach EN 16931. Die Korrektur folgt der Steuerbehandlung der
 * Rechnung, nicht dem Stand am Tag der Korrektur: § 17 Abs. 1 Satz 1 UStG berichtigt die für den ursprünglichen Umsatz
 * geschuldete Steuer, der eines Kleinunternehmers ist steuerfrei (§ 19 Abs. 1 UStG, Abschn. 19.7 Abs. 3 UStAE; wie das Storno
 * aus dem Fremdsystem und die eigene Korrektur, #2014); die Steuer je Satz rechnet sie aus dem Gesamtstand der Rechnung und ihrer Korrekturen (#2079).
 */

export type KorrigierteRechnung = {
  number: string;
  issueDate: string;
  /** Erhaltene Gutschrift: Die Meldungen nennen sie so (#3744) */
  documentType?: InvoiceDocumentType | null;
  taxTreatment: TaxTreatment;
  rates: number[];
};

/** Welche Behandlungen eine Steuerkategorie meint, in der kurzen Form */
const behandlungenDer = (category: string) => (TREATMENTS_OF_CATEGORY[category] ?? []).map((t) => TAX_TREATMENTS[t].kurz).join(" oder ") || "unbekannt";

/** Was an der Datei nicht zur Rechnung (und zu den bestätigten Angaben) passt, oder null; klein geschrieben wie beim Storno */
export function korrekturMismatch(xml: IncomingInvoice, rechnung: KorrigierteRechnung, input?: { number: string; issueDate: string }): string | null {
  if (!isCancellation(xml)) return "die E-Rechnung ist keine Gutschrift und hat keinen negativen Betrag";
  if (xml.currency !== "EUR") return `sie lautet auf ${xml.currency}`;
  if (input && xml.number !== input.number) return `Nummer ${xml.number} statt ${input.number}`;
  if (input && xml.issueDate !== input.issueDate) return `Datum ${formatDate(xml.issueDate)} statt ${formatDate(input.issueDate)}`;
  const { wort } = belegartWorte(rechnung.documentType);
  const ref = (xml.precedingInvoices ?? []).find((r) => r.number === rechnung.number);
  if (!ref) return `sie nennt die ${wort} ${rechnung.number} nicht (BT-25)`;
  if (ref.issueDate && ref.issueDate !== rechnung.issueDate)
    return `sie nennt die ${wort} ${rechnung.number} vom ${formatDate(ref.issueDate)} statt vom ${formatDate(rechnung.issueDate)} (BT-26)`;
  if (xml.issueDate < rechnung.issueDate) return `sie ist älter als die ${wort} ${rechnung.number}`;
  const fremd = xml.taxes.find((t) => !TREATMENTS_OF_CATEGORY[t.category]?.includes(rechnung.taxTreatment));
  if (fremd)
    return `sie trägt Steuerkategorie ${fremd.category} zu ${formatRate(fremd.rate)} (${behandlungenDer(fremd.category)}), die ${wort} ${rechnung.number} ist „${TAX_TREATMENTS[rechnung.taxTreatment].kurz}“. Die Korrektur folgt der Behandlung der ${wort}; lass sie im Fremdsystem so schreiben`;
  const satz = xml.taxes.find((t) => !rechnung.rates.includes(t.rate) && (t.base !== 0 || t.tax !== 0));
  if (satz) return `sie mindert ${formatRate(satz.rate)}, die ${wort} ${rechnung.number} hat diesen Steuersatz nicht`;
  if (xml.taxes.some((t) => t.base > 0 || t.tax > 0) || xml.gross >= 0) return "sie erhöht einen Betrag; eine Nachberechnung ist eine neue Rechnung";
  if (xml.taxes.every((t) => t.base === 0 && t.tax === 0)) return "sie nennt keine Beträge je Steuersatz (BG-23)";
  const summe = xml.taxes.reduce((n, t) => n + t.base + t.tax, 0);
  const zuViel = rundungsProblem(xml.rounding);
  if (zuViel) return zuViel;
  if (summe !== xml.gross) return `Netto und Steuer je Satz ergeben ${formatEuro(summe)}, der Gesamtbetrag ist ${formatEuro(xml.gross)}`;
  return null;
}

/** Netto und Steuer je Steuersatz der E-Rechnung, ohne leere Sätze, höchster Satz zuerst */
function jeSatz(xml: IncomingInvoice) {
  const sums = new Map<number, { rate: number; base: number; tax: number }>();
  for (const t of xml.taxes) {
    const sum = sums.get(t.rate) ?? { rate: t.rate, base: 0, tax: 0 };
    sums.set(t.rate, { rate: t.rate, base: sum.base + t.base, tax: sum.tax + t.tax });
  }
  return [...sums.values()].filter((t) => t.base !== 0 || t.tax !== 0).sort((a, b) => b.rate - a.rate);
}

/**
 * Positionen der Korrektur, eine je Satz, im Preismodus der Rechnung, mit der Steuer aus dem Gesamtstand
 * (`correctionCalculation`, wie beim Festschreiben einer eigenen Korrektur). Netto und Steuer je Satz der Datei müssen
 * centgenau dazu passen, sonst stünden in Haben andere Beträge als auf dem Beleg, den der Kunde bekommen hat. Der
 * Rundungsbetrag (BT-114) kommt danach dazu; `cent` ist, was Haben davon schon auf die Rechnung gelegt hat (centImBeleg):
 * Das Fremdsystem rechnet den Gesamtstand ohne ihn.
 */
export function korrekturZeilen(
  xml: IncomingInvoice,
  priceMode: PriceMode,
  versiegelt: TaxBreakdown[],
  number: string,
  art?: Belegart,
  cent: ReadonlyMap<number, number> = new Map(),
): ({ ok: true } & RebuiltInvoice) | { ok: false; problem: string } {
  const saetze = jeSatz(xml);
  const lines = saetze.map((t, i) => ({
    position: i + 1,
    description: `Korrektur ${number}${saetze.length > 1 ? ` (${formatRate(t.rate)})` : ""}`,
    quantity: 1000,
    unit: "Psch." as const,
    unitPrice: priceMode === "brutto" ? t.base + t.tax : t.base,
    taxRate: t.rate as RebuiltInvoice["lines"][number]["taxRate"],
  }));
  const gedruckt = versiegelt.map((t) => ({ ...t, base: t.base - (cent.get(t.rate) ?? 0) }));
  const adjusted = correctionCalculation(computeInvoice(lines, priceMode), lines, priceMode, gedruckt);
  for (const t of saetze) {
    const haben = adjusted.totals.taxes.find((x) => x.rate === t.rate) ?? { base: 0, tax: 0 };
    if (haben.tax !== t.tax)
      return {
        ok: false,
        problem: `die Steuer passt nicht zum Gesamtstand der ${belegartWorte(art).wort}: zu ${formatRate(t.rate)} laut Datei ${formatEuro(t.tax)}, aus dem Gesamtstand ${formatEuro(haben.tax)}`,
      };
    if (haben.base !== t.base)
      return {
        ok: false,
        problem: `das Netto passt nicht zum Gesamtstand der ${belegartWorte(art).wort}: zu ${formatRate(t.rate)} laut Datei ${formatEuro(t.base)}, aus dem Gesamtstand ${formatEuro(haben.base)}`,
      };
  }
  const rechnung = { priceMode, totals: adjusted.totals, lines: lines.map((l, i) => ({ ...l, net: adjusted.lineNets[i]! })) };
  return { ok: true, ...mitRundung(rechnung, xml.rounding) };
}
