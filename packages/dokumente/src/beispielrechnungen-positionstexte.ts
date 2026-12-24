// Beispielrechnungen mit Beschreibung der Position (BT-154) und mit Textzeilen zwischen den Positionen (#1210, Hinweise in
// BT-22); Teil von BEISPIELRECHNUNGEN
import { euBuyer, mixedRateLines, sampleDocument, zeroRateLines } from "./samples.ts";
import type { InvoiceDocument } from "./types.ts";

/** Kopftext, eine Textzeile nach einer Position mit Preis und eine in einer Pauschale aus zwei Positionen ohne Preis */
function mitTextzeilen(format: InvoiceDocument["format"]): InvoiceDocument {
  const doc = sampleDocument({ lines: mixedRateLines, format, intro: "Vielen Dank für Ihren Auftrag." });
  const zeilen = [
    { textAfter: "Inbegriffen:\n- *Vorbereitung*\n- Nachbereitung" },
    { hidePrice: true, textAfter: "Lieferung in der Folgewoche" },
    { hidePrice: true },
  ];
  return { ...doc, lines: doc.lines.map((line, i) => ({ ...line, ...zeilen[i] })) };
}

/** Beschreibung unter der Bezeichnung (BT-154) */
function mitBeschreibung(format: InvoiceDocument["format"]): InvoiceDocument {
  const doc = sampleDocument({ format });
  doc.lines[0]!.detail = "Konzeption und Umsetzung\nlaut Rahmenvertrag RV-2026-17";
  return doc;
}

/** Zwei Textzeilen an einen Käufer im EU-Ausland: mehrere Hinweise (BT-22) in einer grenzüberschreitenden Rechnung */
function insAusland(format: InvoiceDocument["format"]): InvoiceDocument {
  const doc = sampleDocument({ format, buyer: euBuyer, lines: [...zeroRateLines, ...zeroRateLines], taxTreatment: "reverse_charge" });
  return { ...doc, lines: doc.lines.map((line, i) => ({ ...line, textAfter: `Teil ${i + 1} von 2` })) };
}

export const POSITIONSTEXTE: Record<string, InvoiceDocument> = Object.fromEntries(
  (["zugferd", "xrechnung-cii", "xrechnung-ubl"] as const).flatMap((format) => [
    [`positionstext-${format}`, mitBeschreibung(format)],
    [`textzeile-${format}`, mitTextzeilen(format)],
    [`textzeile-ausland-${format}`, insAusland(format)],
  ]),
);
