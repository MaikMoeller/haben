import { leistungsdatum } from "./leistungsdatum.ts";
import type { Cents } from "./money.ts";
import { type VatTerritory, vatTerritory } from "./vat-territories.ts";

/*
 * Kann für eine Eingangsrechnung, die keine E-Rechnung ist, eine nötig sein (#4058)? Nur für einen Hinweis: Ob der
 * Lieferant die Übergangsregel nutzen darf, weiß Haben nicht, und Buchung und Vorsteuer ändern sich nicht.
 *
 * Quellen: § 14 Abs. 2 Satz 2 Nr. 1 und § 27 Abs. 38 UStG, §§ 33 und 34a UStDV, BMF-Schreiben vom 15.10.2024 (Rn. 12 bis
 * 23, 55 bis 65) in der Fassung vom 15.10.2025, das Kleinunternehmer ausnimmt, und vom 15.10.2026 (Rn. 2), Fragen und
 * Antworten des BMF zur E-Rechnung (Fragen 4, 11 und 12b).
 */

/**
 * Was am Lieferanten vermerkt ist: `uebergang_2027` darf 2027 noch sonstige Rechnungen schicken (§ 27 Abs. 38 Nr. 2 und 3
 * UStG), `kleinunternehmer` immer (§ 34a Satz 4 UStDV)
 */
export const E_INVOICE_EXEMPTIONS = ["uebergang_2027", "kleinunternehmer"] as const;
export type EInvoiceExemption = (typeof E_INVOICE_EXEMPTIONS)[number];

export interface EingangsrechnungOhneFormat {
  /** YYYY-MM-DD, leer ohne Angabe */
  belegdatum: string;
  leistungVon: string | null;
  leistungBis: string | null;
  /** Gesamtbetrag in Euro; null, solange er fehlt */
  brutto: Cents | null;
  steuerAusgewiesen: boolean;
  /** `land` null: kein Kontakt gewählt */
  lieferant: { land: string | null; plz: string; vatTerritory: VatTerritory | null; ustId: string; eInvoiceExemption: EInvoiceExemption | null };
}

/** 2027 zählt die Umsatzgrenze der Übergangsregel von 800.000 €, danach bleiben nur die Ausnahmen */
export type ERechnungStufe = "umsatzgrenze" | "ausnahmen";

/** § 33 UStDV: bis zu diesem Gesamtbetrag geht immer eine sonstige Rechnung */
const KLEINBETRAG: Cents = 25_000;

/** Ansässig im Inland: laut Kontakt, ohne ihn nur dann nicht, wenn die USt-IdNr. aus einem anderen Land ist */
function imInland(lieferant: EingangsrechnungOhneFormat["lieferant"]): boolean {
  const { land, plz, ustId } = lieferant;
  // Helgoland und Büsingen sind kein Inland (§ 1 Abs. 2 UStG)
  if (land !== null) return land === "DE" && vatTerritory(land, plz, lieferant.vatTerritory) === null;
  return ustId === "" || ustId.startsWith("DE");
}

/**
 * Die Stufe, zu der der Hinweis gehört, sonst null. Der Umsatz muss ab 2027 ausgeführt sein. Welche Stufe gilt, sagt das
 * Belegdatum: Die Übergangsregel endet mit der Übermittlung (§ 27 Abs. 38 Nr. 2 UStG), und eine vor dem Stichtag erteilte
 * Vorausrechnung bleibt zulässig, auch wenn die Leistung danach kommt (BMF-Schreiben vom 15.10.2026, Rn. 2).
 */
export function eRechnungHinweis({ belegdatum, leistungVon, leistungBis, brutto, steuerAusgewiesen, lieferant }: EingangsrechnungOhneFormat) {
  if (belegdatum < "2027-01-01" || leistungsdatum({ belegdatum, leistungVon, leistungBis }) < "2027-01-01") return null;
  if (brutto === null || brutto <= KLEINBETRAG || !steuerAusgewiesen || !imInland(lieferant)) return null;
  if (lieferant.eInvoiceExemption === "kleinunternehmer") return null;
  const stufe: ERechnungStufe = belegdatum < "2028-01-01" ? "umsatzgrenze" : "ausnahmen";
  return stufe === "umsatzgrenze" && lieferant.eInvoiceExemption === "uebergang_2027" ? null : stufe;
}
