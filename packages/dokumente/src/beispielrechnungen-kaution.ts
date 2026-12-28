// Beispielrechnungen mit Kaution (#1664), im XML Kategorie E mit eigenem Grund; Teil von BEISPIELRECHNUNGEN
import { sampleDocument } from "./samples.ts";
import type { InvoiceDocument } from "./types.ts";

export const MIETE_MIT_KAUTION: NonNullable<NonNullable<Parameters<typeof sampleDocument>[0]>["lines"]> = [
  { description: "Miete Lastenrad, Wochenende", quantity: 1000, unit: "Psch.", unitPrice: 100_00, taxRate: 1900 },
  { description: "Kaution Lastenrad", quantity: 1000, unit: "Psch.", unitPrice: 200_00, taxRate: 0, kaution: true },
];
/** Dieselbe Rechnung ohne Umsatzsteuer: Leistung und Kaution teilen sich im XML die Gruppe der Kategorie E */
export const STEUERFREI_MIT_KAUTION = MIETE_MIT_KAUTION.map((line) => ({ ...line, taxRate: 0 as const }));

/** In allen drei Formaten: netto, brutto mit Gesamtrabatt, als Storno, als Kleinunternehmer und neben einer Leistung zu 0 % */
export const KAUTIONEN: Record<string, InvoiceDocument> = Object.fromEntries(
  (["zugferd", "xrechnung-cii", "xrechnung-ubl"] as const).flatMap((format) => [
    [`kaution-${format}`, sampleDocument({ format, lines: MIETE_MIT_KAUTION })],
    [
      `kaution-brutto-gesamtrabatt-${format}`,
      sampleDocument({ format, lines: MIETE_MIT_KAUTION, priceMode: "brutto", discount: { kind: "prozent", value: 1000 } }),
    ],
    [`kaution-storno-${format}`, sampleDocument({ kind: "storno", format, lines: MIETE_MIT_KAUTION })],
    [`kaution-kleinunternehmer-${format}`, sampleDocument({ format, lines: STEUERFREI_MIT_KAUTION, taxTreatment: "kleinunternehmer" })],
    [`kaution-nullsatz-${format}`, sampleDocument({ format, lines: STEUERFREI_MIT_KAUTION })],
  ]),
);
