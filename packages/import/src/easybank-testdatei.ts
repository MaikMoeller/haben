import { strToU8, zipSync } from "fflate";

/*
 * Erfundene `Umsätze.xlsx` der easybank-Kreditkarte für Tests (#3864), im Aufbau der Beispieldatei: geteilte Zeichenketten,
 * Titel- und Leerzeilen als leere Texte, Kopfblock, zweimal „Buchungsdatum“, lange Referenzen als Zahlenzelle.
 * test-fixtures/easybank/umsaetze.xlsx ist die Datei mit den Vorgaben.
 */

export const EASYBANK_TEST_IBAN = "DE18201306001000000001";

export interface EasybankTestUmsatz {
  referenz: string | number;
  belegdatum: string;
  buchungsdatum: string;
  betrag: string;
  beschreibung: string;
  typ: string;
  status: string;
  originalbetrag: string;
  details: string;
}

/** Ein abgerechneter Umsatz in Euro mit Textreferenz; `teile` überschreibt einzelne Spalten */
export function easybankUmsatz(teile: Partial<EasybankTestUmsatz> = {}): EasybankTestUmsatz {
  const betrag = teile.betrag ?? "-21,42 €";
  return {
    referenz: "TEST-REFERENZ",
    belegdatum: "03.12.2026",
    buchungsdatum: "04.12.2026",
    betrag,
    beschreibung: "Softwarehaus",
    typ: betrag.startsWith("+") ? "Gutschrift" : "Belastung",
    status: "abgerechnet",
    originalbetrag: betrag,
    details: "SOFTWAREHAUS*ABO   BERLIN   DEU",
    ...teile,
  };
}

/** Vier gebuchte Umsätze und eine Vormerkung von −50,00 € */
export const EASYBANK_TEST_UMSAETZE: EasybankTestUmsatz[] = [
  easybankUmsatz({
    referenz: 1.2345e22,
    belegdatum: "29.11.2026",
    buchungsdatum: "01.12.2026",
    betrag: "-117,30 €",
    originalbetrag: "-129,00 USD",
    beschreibung: "Musterhandel",
    details: "WWW.MUSTERHANDEL.EXAMPLE     LONDON        GBR",
  }),
  easybankUmsatz({
    referenz: 123450000000000,
    belegdatum: "20.12.2026",
    buchungsdatum: "",
    betrag: "-50,00 €",
    beschreibung: "Testcafé",
    status: "vorgemerkt",
  }),
  easybankUmsatz({
    referenz: "TEST0000000000000000001",
    belegdatum: "19.12.2026",
    buchungsdatum: "19.12.2026",
    betrag: "+300,00 €",
    beschreibung: "Per Lastschrift dankend erhalten",
    details: "Per Lastschrift dankend erhalten",
  }),
  easybankUmsatz({ referenz: 2.3456e22 }),
  easybankUmsatz({ referenz: 3.4567e22, betrag: "+3,42 €" }),
];

export interface EasybankTestdatei {
  /** Felder des Kopfblocks; eine Zahl wird eine Zahlenzelle */
  felder?: Record<string, string | number>;
  umsaetze?: EasybankTestUmsatz[];
}

const SPALTEN = "ABCDEFGHIJKLMNO";

const KOPFZEILE = [
  "Referenznummer",
  "Buchungsdatum",
  "Buchungsdatum",
  "Betrag",
  "Beschreibung",
  "Typ",
  "Status",
  "Kartennummer",
  "Originalbetrag",
  "Mögliche Zahlpläne",
  "Land",
  "Karteninhaber",
  "Kartennetzwerk",
  "Kontaktlose Bezahlung",
  "Details",
];

const xml = (wert: string) => wert.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function easybankDatei({ felder = {}, umsaetze = EASYBANK_TEST_UMSAETZE }: EasybankTestdatei = {}): Uint8Array {
  const kopf: Record<string, string | number> = {
    Kontonummer: 1000000001,
    IBAN: EASYBANK_TEST_IBAN,
    Kontoname: "easybank Kreditkarte Test",
    Kontotyp: "Kreditkarte",
    Kreditrahmen: "5.000,00",
    Verfügungsrahmen: "4.200,00",
    Status: "Aktiv",
    Stand: "23 Dez 26",
    ...felder,
  };
  const zeilen: (string | number)[][] = [
    [""],
    ["Transaktionsansicht"],
    [""],
    ...Object.entries(kopf),
    [""],
    KOPFZEILE,
    ...umsaetze.map((u) => [
      u.referenz,
      u.belegdatum,
      u.buchungsdatum,
      u.betrag,
      u.beschreibung,
      u.typ,
      u.status,
      "411111******1111",
      u.originalbetrag,
      "Nein",
      "DE",
      "MAX MUSTERMANN",
      "Mastercard",
      "Nein",
      u.details,
    ]),
  ];
  const texte: string[] = [];
  const zelle = (wert: string | number, adresse: string) => {
    if (typeof wert === "number") return `<c r="${adresse}"><v>${wert}</v></c>`;
    const bisher = texte.indexOf(wert);
    const index = bisher >= 0 ? bisher : texte.push(wert) - 1;
    return `<c r="${adresse}" t="s"><v>${index}</v></c>`;
  };
  const daten = zeilen
    .map((zeile, nr) => `<row r="${nr + 1}">${zeile.map((wert, spalte) => zelle(wert, `${SPALTEN[spalte]}${nr + 1}`)).join("")}</row>`)
    .join("");
  return zipSync({
    "xl/workbook.xml": strToU8(
      '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    ),
    "xl/_rels/workbook.xml.rels": strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData>${daten}</sheetData></worksheet>`),
    "xl/sharedStrings.xml": strToU8(`<sst>${texte.map((wert) => `<si><t xml:space="preserve">${xml(wert)}</t></si>`).join("")}</sst>`),
  });
}
