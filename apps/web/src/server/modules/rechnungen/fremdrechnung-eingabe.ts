import { belegartWorte, TAX_TREATMENT_KEYS, mitRundung, rundungsProblem } from "@haben/core";
import { parseEInvoiceXml } from "@haben/dokumente";
import { z } from "zod";
import { outgoingTaxDetailsSchema } from "./tax-details.ts";
import { assertOriginal } from "./fremdrechnung-original.ts";
import { fremdNummerSchema } from "./fremdsystem.ts";
import { fremdReferenzFelder } from "./fremdrechnung-referenzen.ts";
import { empfaengerSchema } from "./sammelkontakt-empfaenger.ts";
import { RATES, rebuild } from "./fremdrechnung-steuer.ts";
import { InvoiceError } from "./invoice-error.ts";

/* Angaben zu einer Ausgangsrechnung aus einem Fremdsystem (#660), geprüft so weit es ohne Datenbank geht */

/** Nur positive Beträge: Eine erhaltene Gutschrift trägt ihren Betrag positiv, negativ wäre ein Storno */
const cents = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** Belegart: Gutschrift ist die vom Kunden ausgestellte Ausgangsrechnung (#2584), gebucht wird sie wie eine Rechnung */
export const FOREIGN_ARTS = ["rechnung", "gutschrift"] as const;
export type ForeignArt = (typeof FOREIGN_ARTS)[number];

export const foreignInvoiceSchema = z.object({
  number: fremdNummerSchema,
  issueDate: z.iso.date(),
  /** Fälligkeit; eine Gutschrift nennt oft keine („Der Betrag wird überwiesen“), dann gilt der Tag der Gutschrift */
  dueDate: z.iso.date().optional(),
  art: z.enum(FOREIGN_ARTS).default("rechnung"),
  serviceFrom: z.iso.date().nullable().default(null),
  serviceTo: z.iso.date().nullable().default(null),
  contactId: z.uuid(),
  taxTreatment: z.enum(TAX_TREATMENT_KEYS).default("regulaer"),
  /** Befreiungsvorschrift wie auf der Rechnung, z. B. „Steuerfrei nach § 4 Nr. 14 UStG“; bei steuerfreien Umsätzen Pflicht */
  exemptionReason: z.string().trim().max(500).default(""),
  /** Tatsächlicher Leistungsort wie im Rechnungseditor (#1392); null = ungeklärt, nie aus der Kundenanschrift abgeleitet */
  taxDetails: outgoingTaxDetailsSchema,
  /** Netto und Steuer je Steuersatz (Basispunkte), wie auf der Rechnung ausgewiesen */
  taxes: z
    .array(z.strictObject({ rate: z.number().int().min(0).max(10_000), net: cents, tax: cents }))
    .min(1)
    .max(20),
  /** Bestellnummer, Auftragsnummer und Verwendungszweck für den Bankabgleich (#2554) */
  ...fremdReferenzFelder,
  /** Empfänger hinter einem Sammelkontakt, wenn die E-Rechnung keinen nennt (#4484) */
  empfaenger: empfaengerSchema.optional(),
  /** Kostenstellen der ganzen Rechnung, auch bei mehreren Steuersätzen (#3806) */
  kost1Id: z.uuid().nullable().default(null),
  kost2Id: z.uuid().nullable().default(null),
  /** Bestätigung der Umsatzgrenze wie beim Festschreiben: gilt nur für die Werte, die Haben zuvor gemeldet hat */
  bestaetigt: z.strictObject({ umsatz: cents, rechnung: cents, grenze: cents, vorjahresumsatz: cents.optional() }).optional(),
});

export type ForeignInvoiceInput = z.input<typeof foreignInvoiceSchema>;

export type AdoptInput = z.output<typeof foreignInvoiceSchema>;

/** Die Angaben geprüft, so weit es ohne Datenbank geht, mit Fälligkeit, Summen und Positionen */
export function rechnungsAngaben(raw: ForeignInvoiceInput, original: Uint8Array, xml: string | null) {
  const input = foreignInvoiceSchema.parse(raw);
  const worte = belegartWorte(input.art);
  assertOriginal(original);
  // Eine Gutschrift nennt oft keine Fälligkeit („Der Betrag wird überwiesen“); sie ist mit ihrem Datum fällig, die Zahlung
  // findet der Bankabgleich über Betrag, Kunde und Verwendungszweck
  const dueDate = input.dueDate ?? (input.art === "gutschrift" ? input.issueDate : null);
  if (!dueDate) throw new InvoiceError("Das Fälligkeitsdatum fehlt.");
  if (dueDate < input.issueDate) throw new InvoiceError(`Das Fälligkeitsdatum liegt vor dem ${worte.datum}.`);
  if (Date.parse(dueDate) - Date.parse(input.issueDate) > 365 * 86_400_000) throw new InvoiceError("Das Zahlungsziel darf höchstens 365 Tage betragen.");
  if (input.taxes.some((t) => !RATES.has(t.rate))) throw new InvoiceError("Haben kennt für Rechnungen nur die Steuersätze 0 %, 7 % und 19 %.");
  if (input.serviceFrom && input.serviceTo && input.serviceFrom > input.serviceTo) throw new InvoiceError("Der Leistungszeitraum endet vor seinem Beginn.");
  if (new Set(input.taxes.map((t) => t.rate)).size !== input.taxes.length)
    throw new InvoiceError("Jeder Steuersatz darf nur einmal vorkommen; Zeilen mit demselben Satz bitte zusammenrechnen.");
  // Nur aus der E-Rechnung, nie aus den Angaben (BT-114, #4610)
  const rounding = xml ? parseEInvoiceXml(xml).rounding : 0;
  const zuViel = rundungsProblem(rounding);
  if (zuViel) throw new InvoiceError(`Die E-Rechnung in der Datei passt nicht: ${zuViel}.`);
  const rebuilt = mitRundung(rebuild(input.taxes, input.number, input.art), rounding);
  // Wie beim Festschreiben: eine Rechnung über 0 € gibt es nicht (und die Buchung wäre leer)
  if (rebuilt.totals.gross <= 0) throw new InvoiceError("Der Gesamtbetrag muss größer als 0 sein.");
  return { input, documentType: input.art === "gutschrift" ? input.art : null, dueDate, original, ...rebuilt };
}
