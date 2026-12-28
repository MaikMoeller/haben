import { type Eroeffnungsbilanz, formatDecimal, type HinterlegungZeile } from "@haben/core";
import { formatDate } from "./format.ts";
import { renderHinterlegungPdf } from "./pdf.ts";

/*
 * Eröffnungsbilanz einer GmbH oder UG als PDF (#4172), auf dem Blatt der Bilanz zur Hinterlegung. Die Posten rechnet
 * eroeffnungsbilanz in @haben/core; hier wird nur formatiert. Unterschrieben wird sie mit Datum (§ 245 Satz 1, § 242 Abs. 1
 * Satz 2 HGB), von den Geschäftsführern (§ 35 Abs. 1 GmbHG).
 */

const zeile = ({ label, betrag, vermerk }: HinterlegungZeile) => ({ label, betrag: formatDecimal(betrag), vorjahr: "", ...(vermerk ? { vermerk } : {}) });

/** Druckfertige Texte für templates/hinterlegung.typ. Vor der Eintragung fehlt die Registernummer; dann fehlt nur ihre Zeile */
export function eroeffnungsbilanzPdfData({ firma, stichtag, aktiva, passiva, summe }: Eroeffnungsbilanz) {
  const title = `Eröffnungsbilanz zum ${formatDate(stichtag)}`;
  const register = [firma.registergericht, firma.registernummer].filter(Boolean).join(", ");
  return {
    docTitle: `${title} – ${firma.name}`,
    author: firma.name,
    firma: firma.name,
    kopf: [firma.sitz && `Sitz: ${firma.sitz}`, register && `Registergericht: ${register}`].filter(Boolean),
    title,
    spalten: { jahr: formatDate(stichtag), vorjahr: null },
    aktiva: aktiva.map(zeile),
    passiva: passiva.map(zeile),
    summeAktiva: zeile({ label: "Summe Aktiva", betrag: summe, vorjahr: null }),
    summePassiva: zeile({ label: "Summe Passiva", betrag: summe, vorjahr: null }),
    unterschrift: "Ort, Datum, Unterschrift der Geschäftsführung",
  };
}

/** PDF/A-3b; `today` ist das Erstellungsdatum in den Metadaten */
export function buildEroeffnungsbilanzPdf(bilanz: Eroeffnungsbilanz, today: string): Uint8Array {
  return renderHinterlegungPdf(eroeffnungsbilanzPdfData(bilanz), today);
}
