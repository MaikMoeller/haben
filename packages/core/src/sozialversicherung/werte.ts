import type { BasisPoints, Cents } from "../money.ts";

/** Werte für gewerbliche Minijobs je Monat in Cent und Basispunkten. */
export interface SvJahreswerte {
  /** Beitragssatz der allgemeinen Rentenversicherung */
  rv: BasisPoints;
  /** Umlagesatz für das Insolvenzgeld (U3) */
  insolvenzgeld: BasisPoints;
  /** Geringfügigkeitsgrenze je Monat */
  geringfuegigkeitsgrenze: Cents;
  /** Pauschalbeitrag des Arbeitgebers zur Krankenversicherung im gewerblichen Minijob */
  minijobKv: BasisPoints;
  /** Pauschalbeitrag des Arbeitgebers zur Rentenversicherung im gewerblichen Minijob */
  minijobRvAg: BasisPoints;
  /** Mindestbeitragsbemessungsgrundlage der Rentenversicherung im Minijob je Monat */
  minijobRvMindestbemessung: Cents;
  /** Einheitliche Pauschsteuer im Minijob */
  minijobPauschsteuer: BasisPoints;
  /** Umlage U1 der Minijob-Zentrale */
  minijobU1: BasisPoints;
  /** Umlage U2 der Minijob-Zentrale */
  minijobU2: BasisPoints;
}

export type SvJahr = { jahr: number; werte: SvJahreswerte; quellen: Record<keyof SvJahreswerte, string> };

const GII = "https://www.gesetze-im-internet.de";
const MINIJOB_ZENTRALE_2025 = "Minijob-Zentrale, Abgabentabelle für gewerbliche Minijobs 2025 (https://magazin.minijob-zentrale.de/minijob-abgaben-2025/)";
const MINIJOB_ZENTRALE_2026 =
  "Minijob-Zentrale, „Der gewerbliche Minijob: Beiträge, Umlagen und Steuern“, Tabelle „Alle Abgaben in der Übersicht“ (https://www.minijob-zentrale.de/DE/fuer-gewerbetreibende/abgaben-und-steuern/abgaben-und-steuern_node.html)";

export const SV_2025: SvJahr = {
  jahr: 2025,
  werte: {
    rv: 1860,
    insolvenzgeld: 15,
    geringfuegigkeitsgrenze: 556_00,
    minijobKv: 1300,
    minijobRvAg: 1500,
    minijobRvMindestbemessung: 175_00,
    minijobPauschsteuer: 200,
    minijobU1: 110,
    minijobU2: 22,
  },
  quellen: {
    rv: `RVBeitrSBek 2025 vom 19.11.2024, BGBl. 2024 I Nr. 368, allgemeine Rentenversicherung 18,6 % (${GII}/rvbeitrsbek_2025/)`,
    insolvenzgeld: `§ 360 SGB III (${GII}/sgb_3/__360.html), nach Ende der Absenkung wieder 0,15 %. ${MINIJOB_ZENTRALE_2025}`,
    geringfuegigkeitsgrenze: `BMAS vom 30.11.2023, BAnz AT 07.12.2023 B1, ab 01.01.2025 556 € nach § 8 Abs. 1a SGB IV (${GII}/sgb_4/__8.html)`,
    minijobKv: `§ 249b Satz 1 SGB V (${GII}/sgb_5/__249b.html), 13 %. ${MINIJOB_ZENTRALE_2025}`,
    minijobRvAg: `§ 168 Abs. 1 Nr. 1b und § 172 Abs. 3 SGB VI (${GII}/sgb_6/__168.html, ${GII}/sgb_6/__172.html), 15 %. ${MINIJOB_ZENTRALE_2025}`,
    minijobRvMindestbemessung: `§ 163 Abs. 8 SGB VI (${GII}/sgb_6/__163.html), mindestens 175 €`,
    minijobPauschsteuer: `§ 40a Abs. 2 EStG (${GII}/estg/__40a.html), einheitliche Pauschsteuer 2 %`,
    minijobU1: `${MINIJOB_ZENTRALE_2025}, Umlage U1 1,10 %`,
    minijobU2: `${MINIJOB_ZENTRALE_2025}, Umlage U2 0,22 %`,
  },
};

/**
 * Werte 2026. Jede Zahl ist mit Quelle belegt; die Sekundärquellen (Kassen, Minijob-Zentrale) stimmen mit den
 * genannten Vorschriften überein. Der Abgleich mit dem PAP 2026 der Lohnsteuer steht in `werte.test.ts`.
 */
export const SV_2026: SvJahr = {
  jahr: 2026,
  werte: {
    rv: 1860,
    insolvenzgeld: 15,
    geringfuegigkeitsgrenze: 603_00,
    minijobKv: 1300,
    minijobRvAg: 1500,
    minijobRvMindestbemessung: 175_00,
    minijobPauschsteuer: 200,
    minijobU1: 80,
    minijobU2: 22,
  },
  quellen: {
    rv: `Bekanntmachung der Beitragssätze in der allgemeinen Rentenversicherung und der knappschaftlichen Rentenversicherung für das Jahr 2026 vom 24.11.2025, BGBl. 2025 I Nr. 291: „weiterhin … 18,6 Prozent“ (${GII}/rvbeitrsbek_2026/)`,
    insolvenzgeld: `§ 360 SGB III: „Der Umlagesatz beträgt 0,15 Prozent“ (${GII}/sgb_3/__360.html); abweichende Verordnungen nach § 361 SGB III gab es nur für 2022 bis 2024`,
    geringfuegigkeitsgrenze: `§ 8 Abs. 1a SGB IV (${GII}/sgb_4/__8.html): Mindestlohn 13,90 € × 130 / 3 = 602,33 €, auf volle Euro aufgerundet 603 €; bekannt gemacht vom BMAS, BAnz AT 20.11.2025 B1`,
    minijobKv: `§ 249b Satz 1 SGB V: 13 % des Arbeitsentgelts (${GII}/sgb_5/__249b.html); ${MINIJOB_ZENTRALE_2026}`,
    minijobRvAg: `§ 168 Abs. 1 Nr. 1b SGB VI (15 %, Rest trägt der Versicherte) und § 172 Abs. 3 SGB VI bei Befreiung (${GII}/sgb_6/__168.html); ${MINIJOB_ZENTRALE_2026}`,
    minijobRvMindestbemessung: `§ 163 Abs. 8 SGB VI: „mindestens jedoch der Betrag in Höhe von 175 Euro“ (${GII}/sgb_6/__163.html)`,
    minijobPauschsteuer: `§ 40a Abs. 2 EStG: „Pauschsteuersatz in Höhe von insgesamt 2 Prozent“ (${GII}/estg/__40a.html)`,
    minijobU1: `${MINIJOB_ZENTRALE_2026}: Umlage 1 (U1) 0,8 %; Satz der Knappschaft-Bahn-See, nicht im Gesetz`,
    minijobU2: `${MINIJOB_ZENTRALE_2026}: Umlage 2 (U2) 0,22 %; Satz der Knappschaft-Bahn-See, nicht im Gesetz`,
  },
};
