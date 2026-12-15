import type { BasisPoints, Cents } from "./money.ts";
import { EXPENSE_CATEGORIES, type Kontenrahmen } from "./posting.ts";
import { nichtAbziehbareNebenleistungen } from "./steuerzahlung.ts";

/** Nicht abziehbarer Teil der Bewirtung (§ 4 Abs. 5 Nr. 2 EStG); Haben bucht sie voll auf das Bewirtungskonto. */
export const BEWIRTUNG_NICHT_ABZIEHBAR: BasisPoints = 3000;

/** DATEV SKR03/SKR04 2026: bestehende Kontenzuordnung der Ertragsteuern und nicht abziehbaren Kosten. */
export const ERTRAGSTEUER_KONTEN = {
  SKR03: {
    kst: ["2200"],
    soli: ["2208"],
    gewst: ["4320"],
    /** Für Vorjahre und Erstattungen; Soli auch auf Kapitalertragsteuer; Gewerbesteuer nach § 4 Abs. 5b EStG */
    kstVorjahre: ["2203", "2204"],
    soliWeitere: ["2209", "2210", "2216"],
    kapest: ["2213"],
    gewstVorjahre: ["2281", "2283"],
    /** Nicht abziehbare Geschenke, Bewirtung und eingeschränkt abziehbare Betriebsausgaben */
    nichtAbziehbar: ["4635", "4636", "4637", "4652", "4654", "4655"],
    rueckstellungKst: "0963",
    rueckstellungGewst: "0956",
  },
  SKR04: {
    kst: ["7600"],
    soli: ["7608"],
    gewst: ["7610"],
    kstVorjahre: ["7603", "7604"],
    soliWeitere: ["7607", "7609", "7633"],
    kapest: ["7630"],
    gewstVorjahre: ["7641", "7643"],
    nichtAbziehbar: ["6620", "6621", "6622", "6642", "6644", "6645"],
    rueckstellungKst: "3040",
    rueckstellungGewst: "3035",
  },
} as const;

/** § 4 Abs. 5 und 5b EStG: bekannte außerbilanzielle Korrekturen, ohne Körperschaftsteuer und Ausschüttungen.
 * https://www.gesetze-im-internet.de/estg/__4.html
 */
export function einzelunternehmenHinzurechnungen(kr: Kontenrahmen, salden: readonly { account: string; saldo: Cents }[]) {
  const k = ERTRAGSTEUER_KONTEN[kr];
  const summe = (konten: readonly string[]) => salden.filter((r) => konten.includes(r.account)).reduce((sum, r) => sum + r.saldo, 0);
  const bewirtung = Math.max(0, summe([EXPENSE_CATEGORIES.bewirtung[kr]]));
  return {
    nichtAbziehbar: summe(k.nichtAbziehbar) + Math.round((bewirtung * BEWIRTUNG_NICHT_ABZIEHBAR) / 10_000) + summe(nichtAbziehbareNebenleistungen(kr)),
    gewerbesteuer: summe([...k.gewst, ...k.gewstVorjahre]),
  };
}
