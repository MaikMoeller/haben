import { dez } from "./dezimal.ts";
import type { Pap2025 } from "./pap.ts";

/**
 * Amtlicher BMF-Programmablaufplan 2025 für die maschinelle Lohnsteuer, ITZBund Berlin.
 * https://www.bmf-steuerrechner.de/jakarta.faces.resource/daten/xmls/Lohnsteuer2025.xml.xhtml
 * Unveränderte Datei vom 23.12.2026. `pap-xml.test.ts` prüft die Werte je Methode.
 * UPEVP und MVSP für die Vorsorgepauschale 2025 stehen in `pap.ts`.
 */
export const PAP_2025: Pap2025 = {
  jahr: 2025,
  quelle: {
    datei: "Lohnsteuer2025.xml",
    version: "1.0",
    stand: "2025-09-17 13:05",
    sha256: "878ea4a0a1e0bb7122e44b02fe7f2e1d70b605768a2b42ec84f895365f4fb7e1",
  },
  // MPARA
  BBGRV: dez("96600"),
  RVSATZAN: dez("0.093"),
  BBGKVPV: dez("66150"),
  kvSatzAnOhneZusatz: dez("0.07"),
  kvZusatzAg: dez("0.0125"),
  pvSatzAgSachsen: dez("0.013"),
  pvSatzAg: dez("0.018"),
  pvSatzAn: dez("0.018"),
  pvSatzAnSachsen: dez("0.023"),
  pvZuschlagKinderlos: dez("0.006"),
  pvAbschlagJeKind: dez("0.0025"),
  W1STKL5: dez("13785"),
  W2STKL5: dez("34240"),
  W3STKL5: dez("222260"),
  GFB: dez("12096"),
  SOLZFREI: dez("19950"),
  // MZTABFB
  arbeitnehmerPauschbetrag: dez("1230"),
  SAP: dez("36"),
  EFA: dez("4260"),
  kinderfreibetrag: dez("9600"),
  kinderfreibetragHalb: dez("4800"),
  // UPEVP
  mindestvorsorgeSatz: dez("0.12"),
  hoechstbetragKlasse3: dez("3000"),
  hoechstbetragVorsorge: dez("1900"),
  // UPTAB25: Zonen des § 32a Abs. 1 EStG
  zone2Bis: dez("17444"),
  zone2: [dez("932.30"), dez("1400")],
  zone3Bis: dez("68481"),
  zone3Ab: dez("17443"),
  zone3: [dez("176.64"), dez("2397"), dez("1015.13")],
  zone4Bis: dez("277826"),
  zone4: [dez("0.42"), dez("10911.92")],
  zone5: [dez("0.45"), dez("19246.67")],
  // MST5_6 und UP5_6
  stkl5Satz42: dez("0.42"),
  stkl5Satz45: dez("0.45"),
  stkl5Oben: dez("1.25"),
  stkl5Unten: dez("0.75"),
  stkl5Mindest: dez("0.14"),
  // MSOLZ
  solzSatz: dez("5.5"),
  solzMilderung: dez("11.9"),
};
