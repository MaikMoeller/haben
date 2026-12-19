import { germanDay, filingPeriodSchema, finanzamtsnummer, type Cents, type UstvaFigures, type VatPeriod } from "@haben/core";
import { encodeIso885915 } from "./iso8859-15.ts";
import { zeichenErsetzen } from "./zeichensatz.ts";

/** Fehlende oder ungültige Angaben für eine ELSTER-Nachricht; die Meldung ist für den Nutzer bestimmt */
export class ElsterEingabeError extends Error {}

/** Hersteller-ID für Testübermittlungen laut ERiC-Dokumentation. */
export const TEST_HERSTELLER_ID = "74931";
/** Testmerker für Testfälle, die der Server annimmt, aber nicht weiterleitet. */
export const TESTMERKER = "700000004";
export const PRODUKT_NAME = "Haben";
/** Version, mit der sich Haben bei ELSTER meldet */
export const PRODUKT_VERSION = "0.1.0";

export interface Datenlieferant {
  name: string;
  strasse: string;
  plz: string;
  ort: string;
}

export interface UstvaXmlInput {
  period: VatPeriod;
  /** 13-stellige Steuernummer im ELSTER-Format */
  steuernummer13: string;
  figures: Pick<UstvaFigures, "kz81" | "kz86" | "kz66" | "kz83"> &
    Partial<
      Pick<
        UstvaFigures,
        | "kz21"
        | "kz60"
        | "kz45"
        | "kz48"
        | "kz46"
        | "kz47"
        | "kz84"
        | "kz85"
        | "kz67"
        | "kz39"
        | "kz41"
        | "kz43"
        | "kz89"
        | "kz93"
        | "kz61"
        | "kz62"
        | "kz64"
        | "kz50"
        | "kz87"
      >
    >;
  datenlieferant: Datenlieferant;
  herstellerId: string;
  produktVersion: string;
  test: boolean;
  /** Berichtigte Anmeldung (Kz 10) */
  berichtigt?: boolean;
  erstellungsdatum?: Date;
}

/** Datenart-Version, die ERiC zum XML erwartet. */
export function ustvaDatenartVersion(year: number): string {
  return `UStVA_${year}`;
}

/** Liest die Datenart-Version aus dem XML (für validate/send ohne Zusatzangaben): UStVA_2026, USt_2025, EUER_2025 */
/** Datum im Namensraum der Taxonomie → Version der Datenart Bilanz; Haben erzeugt nur aktuelle Taxonomien */
export const EBILANZ_TAXONOMIEN: Record<string, string> = { "2024-04-01": "6.8", "2025-04-01": "6.9", "2026-04-01": "6.10" };

export function datenartVersionFromXml(xml: string): string | undefined {
  // Lohnsteuer-Anmeldung: dasselbe Wurzelelement wie die Voranmeldung, aber eigener Namensraum (LStA-2026.xsd)
  const lsta = /<Anmeldungssteuern\b[^>]*elsteranmeldung\/lsta\/v\d{4}"[^>]*\bversion="(\d{4})"/.exec(xml);
  if (lsta?.[1]) return `LStA_${lsta[1]}`;
  const ustva = /<Anmeldungssteuern\b[^>]*\bversion="(\d{4})"/.exec(xml);
  if (ustva?.[1]) return ustvaDatenartVersion(Number(ustva[1]));
  const erklaerung = /<(E20|E30|E50|E77)\b[^>]*\bversion="(\d{4})"/.exec(xml);
  if (erklaerung?.[1] && erklaerung[2]) {
    return `${{ E20: "GewSt", E30: "KSt_30", E50: "USt", E77: "EUER" }[erklaerung[1]]}_${erklaerung[2]}`;
  }
  const kapest = /<KapEStA\b[^>]*\bversion="(\d{4})"/.exec(xml);
  if (kapest?.[1]) return `KapEStA_${kapest[1]}`;
  const nachricht = /<DatenArt>(SonstigeNachrichten)<\/DatenArt>[\s\S]*<Nachricht\b[^>]*\bversion="(\d+)"/.exec(xml);
  if (nachricht?.[1] && nachricht[2]) return `${nachricht[1]}_${nachricht[2]}`;
  const vorauszahlung = /<Vorauszahlung\b[^>]*elsternachricht\/anpassungvorauszahlung\/v\d+"[^>]*\bversion="(\d+)"/.exec(xml);
  if (vorauszahlung?.[1]) return `AnpassungVorauszahlung_${vorauszahlung[1]}`;
  const bank = /<AenderungBankverbindung\b[^>]*\bversion="(\d+)"/.exec(xml);
  if (bank?.[1]) return `AenderungBankverbindung_${bank[1]}`;
  const abholung = /<DatenArt>(PostfachAnfrage|PostfachBestaetigung)<\/DatenArt>[\s\S]*<Datenabholung\b[^>]*\bversion="(\d+)"/.exec(xml);
  if (abholung?.[1] && abholung[2]) return `${abholung[1]}_${abholung[2]}`;
  // E-Bilanz: Version der Taxonomie nach dem Datum im Namensraum (Beispiele zur Datenart Bilanz in der ERiC-Dokumentation)
  if (/<DatenArt>Bilanz<\/DatenArt>/.test(xml)) {
    const taxonomie = /xmlns:de-gcd="http:\/\/www\.xbrl\.de\/taxonomies\/de-gcd-(\d{4}-\d{2}-\d{2})"/.exec(xml)?.[1];
    const version = taxonomie ? EBILANZ_TAXONOMIEN[taxonomie] : undefined;
    if (version) return `Bilanz_${version}`;
  }
  // Lohnsteuerbescheinigung bis VZ 2025: eine Datenart-Version für das ganze Verfahren (Datenartversionmatrix, checkElsterLohn)
  if (/<Verfahren>ElsterLohn<\/Verfahren>/.test(xml)) return "ElsterLohn";
  // Zusammenfassende Meldung: die Datenart ZMDO hat keine Jahresversion (ERiC-Plugin checkZMDO)
  if (/<DatenArt>ZMDO<\/DatenArt>/.test(xml)) return "ZMDO";
  return undefined;
}

/**
 * Trägt das XML irgendeinen Testmerker? Haben setzt 700000004 (Anmeldungen, Erklärungen, Nachrichten),
 * und 700000001 (Postfach); jeder andere Wert gilt ebenso als Test.
 */
export function hasTestmerker(xml: string): boolean {
  return /<Testmerker>\s*[^<\s][^<]*<\/Testmerker>/.test(xml);
}

/** Fehlermeldung, wenn Testmerker im XML und angeforderte Übermittlungsart nicht zusammenpassen */
export function testmerkerMismatch(xml: string, test: boolean): string | undefined {
  if (hasTestmerker(xml) === test) return undefined;
  return test ? "Testübermittlung angefordert, aber das XML trägt keinen Testmerker." : "Echte Übermittlung angefordert, aber das XML trägt einen Testmerker.";
}

/** Maskiert für Text und Attribute; in XML 1.0 unzulässige Steuerzeichen fallen weg (sonst Parserfehler in ERiC) */
export function escapeXml(value: string): string {
  return (
    value
      // biome-ignore lint/suspicious/noControlCharactersInRegex: Steuerzeichen sind hier gesucht
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;")
  );
}

export function checkSteuernummer13(steuernummer13: string): void {
  if (!/^\d{13}$/.test(steuernummer13)) throw new ElsterEingabeError(`Steuernummer muss 13-stellig im ELSTER-Format sein: ${steuernummer13}`);
}

/** Bemessungsgrundlage in vollen Euro: 123456 → "1234" */
export function wholeEuros(cents: Cents): string {
  return String(Math.trunc(cents / 100));
}

/** Betrag mit Komma, ohne Tausenderpunkte: -1200 → "-12,00" */
export function elsterDecimal(cents: Cents): string {
  if (!Number.isSafeInteger(cents)) throw new ElsterEingabeError(`Kein ganzzahliger Centbetrag: ${cents}`);
  const abs = Math.abs(cents);
  const euros = Math.trunc(abs / 100);
  const rest = String(abs % 100).padStart(2, "0");
  return `${cents < 0 ? "-" : ""}${euros},${rest}`;
}

/** Der Tag in Deutschland als JJJJMMTT */
export function yyyymmdd(date: Date): string {
  return germanDay(date).replaceAll("-", "");
}

export function element(name: string, value: string): string {
  return `<${name}>${escapeXml(value)}</${name}>`;
}

export interface TransferKopf {
  verfahren: string;
  datenArt: string;
  /** Fehlt bei Echtfällen */
  testmerker: string | undefined;
  /** Bundesland als Ziel im TransferHeader (ElsterErklaerung, ElsterNachricht) */
  ziel?: string;
  herstellerId: string;
  datenlieferant: string;
}

export interface Nutzdatenblock {
  ticket: string;
  /** F: Finanzamtsnummer, L: Clearingstelle (CS) */
  empfaenger: { id: "F" | "L"; wert: string };
  /** Ohne Produktversion entfällt der Hersteller-Block */
  produktVersion?: string;
  nutzdaten: string[];
}

/** ELSTER-Umschlag: TransferHeader und je Block NutzdatenHeader um die fertigen Nutzdaten */
export function elsterXml(kopf: TransferKopf, bloecke: Nutzdatenblock[]): string {
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<Elster xmlns="http://www.elster.de/elsterxml/schema/v11">`,
    `<TransferHeader version="11">`,
    element("Verfahren", kopf.verfahren),
    element("DatenArt", kopf.datenArt),
    element("Vorgang", "send-Auth"),
    ...(kopf.testmerker ? [element("Testmerker", kopf.testmerker)] : []),
    ...(kopf.ziel !== undefined ? [`<Empfaenger id="L">${element("Ziel", kopf.ziel)}</Empfaenger>`] : []),
    element("HerstellerID", kopf.herstellerId),
    // Der TransferHeader erlaubt nur den Zeichensatz der Datenarten (th000011_extern.xsd); ein „·“ im Firmennamen machte das XML ungültig
    element("DatenLieferant", zeichenErsetzen(kopf.datenlieferant)),
    `<Datei>`,
    element("Verschluesselung", "CMSEncryptedData"),
    element("Kompression", "GZIP"),
    `<TransportSchluessel></TransportSchluessel>`,
    `</Datei>`,
    `</TransferHeader>`,
    `<DatenTeil>`,
    ...bloecke.flatMap((block) => [
      `<Nutzdatenblock>`,
      `<NutzdatenHeader version="11">`,
      element("NutzdatenTicket", block.ticket),
      `<Empfaenger id="${block.empfaenger.id}">${escapeXml(block.empfaenger.wert)}</Empfaenger>`,
      ...(block.produktVersion !== undefined
        ? [`<Hersteller>`, element("ProduktName", PRODUKT_NAME), element("ProduktVersion", block.produktVersion), `</Hersteller>`]
        : []),
      `</NutzdatenHeader>`,
      `<Nutzdaten>`,
      ...block.nutzdaten,
      `</Nutzdaten>`,
      `</Nutzdatenblock>`,
    ]),
    `</DatenTeil>`,
    `</Elster>`,
  ].join("\n");
}

/** Was in den Nutzdaten der Voranmeldung steht; Transferkopf und Testmerker gehören nicht dazu */
export type UstvaNutzdatenInput = Omit<UstvaXmlInput, "produktVersion" | "test">;

/** Der Inhalt von /Elster/DatenTeil/Nutzdatenblock/Nutzdaten: das Element <Anmeldungssteuern>, zeilenweise */
export function ustvaNutzdaten(input: UstvaNutzdatenInput): string[] {
  const { period, figures, datenlieferant: dl } = input;
  checkSteuernummer13(input.steuernummer13);
  // Zeitraum laut ERiC-Schema: 01–12 Monate, 41–44 Kalendervierteljahre
  if (!filingPeriodSchema.safeParse(period).success) {
    throw new ElsterEingabeError(`Ungültiger Zeitraum: ${period.month}`);
  }
  // Den Nullsatz für Photovoltaik (§ 12 Abs. 3 UStG) gibt es seit 2023, Kz 87 erst ab UStVA-2023.xsd (#3407)
  if (period.year < 2023 && Math.trunc((figures.kz87 ?? 0) / 100) !== 0) {
    throw new ElsterEingabeError("Umsätze zu 0 % nach § 12 Abs. 3 UStG (Kz 87) gibt es erst ab 2023.");
  }

  // Steuerbeträge in der Voranmeldung mit Punkt ("17.35"), anders als in den Jahreserklärungen
  const kennzahlen = ustvaKennzahlen(figures).map(({ kz, cents, basis }) =>
    element(`Kz${kz}`, basis ? wholeEuros(cents) : elsterDecimal(cents).replace(",", ".")),
  );
  return anmeldungssteuern(period.year, dl, input.erstellungsdatum, [
    `<Umsatzsteuervoranmeldung>`,
    element("Jahr", String(period.year)),
    element("Zeitraum", String(period.month).padStart(2, "0")),
    element("Steuernummer", input.steuernummer13),
    // Pflichtfeld: Hersteller-ID der Software
    element("Kz09", input.herstellerId),
    ...(input.berichtigt ? [element("Kz10", "1")] : []),
    ...kennzahlen,
    `</Umsatzsteuervoranmeldung>`,
  ]);
}

export interface UstvaKennzahl {
  kz: number;
  cents: Cents;
  /** Bemessungsgrundlage in vollen Euro, sonst Steuerbetrag in Cent */
  basis: boolean;
}

/**
 * Die Kennzahlen, die die Voranmeldung meldet, in aufsteigender Reihenfolge wie im Schema: Bemessungsgrundlagen ab 1 €,
 * Steuerbeträge ab 1 Cent, Kz 83 immer. Das XML und die Ausfüllliste für Mein ELSTER nehmen beide diese Liste.
 */
export function ustvaKennzahlen(figures: UstvaXmlInput["figures"]): UstvaKennzahl[] {
  const liste: UstvaKennzahl[] = [];
  const base = (kz: number, cents: Cents | undefined) => {
    if (cents !== undefined && Math.trunc(cents / 100) !== 0) liste.push({ kz, cents, basis: true });
  };
  const tax = (kz: number, cents: Cents | undefined) => {
    if (cents !== undefined && cents !== 0) liste.push({ kz, cents, basis: false });
  };
  // § 13b: Bemessungsgrundlage und Steuer nur gemeinsam, das fehlende Feld mit 0, etwa bei Netto unter 1 € und Steuer ab
  // 1 Cent; sonst lehnt ERiC ab (Regeln UStVA_Kz46_47_Gemeinsam und UStVA_Kz84_85_Gemeinsam, #2456)
  const paar = (kzBase: number, baseCents: Cents | undefined, kzTax: number, taxCents: Cents | undefined) => {
    if (Math.trunc((baseCents ?? 0) / 100) === 0 && !taxCents) return;
    liste.push({ kz: kzBase, cents: baseCents ?? 0, basis: true }, { kz: kzTax, cents: taxCents ?? 0, basis: false });
  };
  base(21, figures.kz21);
  tax(39, figures.kz39);
  base(41, figures.kz41);
  base(43, figures.kz43);
  base(45, figures.kz45);
  paar(46, figures.kz46, 47, figures.kz47);
  base(48, figures.kz48);
  base(50, figures.kz50);
  base(60, figures.kz60);
  tax(61, figures.kz61);
  tax(62, figures.kz62);
  // Berichtigung nach § 15a UStG mit Vorzeichen, zurückzuzahlen negativ (UStVA-2026.xsd erlaubt das Minus, #3144)
  tax(64, figures.kz64);
  tax(66, figures.kz66);
  tax(67, figures.kz67);
  base(81, figures.kz81);
  liste.push({ kz: 83, cents: figures.kz83, basis: false });
  paar(84, figures.kz84, 85, figures.kz85);
  base(86, figures.kz86);
  base(87, figures.kz87);
  base(89, figures.kz89);
  base(93, figures.kz93);
  return liste;
}

/**
 * Datenlieferant der Anmeldungen (UStVA, LStA), nur Absenderangabe. Längen laut Schema (Name 45, Strasse 30, Ort 30),
 * gekürzt erst nach dem Ersetzen der typografischen Zeichen; der Zeichensatz ist Standard_E_V2 wie im TransferHeader
 * (UStVA-2026.xsd, LStA-2026.xsd).
 */
export function datenlieferantXml(dl: Datenlieferant): string[] {
  const text = (value: string, max?: number) => zeichenErsetzen(value).slice(0, max);
  return [
    `<DatenLieferant>`,
    element("Name", text(dl.name, 45)),
    element("Strasse", text(dl.strasse, 30)),
    element("PLZ", text(dl.plz)),
    element("Ort", text(dl.ort, 30)),
    `</DatenLieferant>`,
  ];
}

/**
 * <Anmeldungssteuern> der Datenart UStVA um einen Steuerfall: Voranmeldung, Antrag auf Dauerfristverlängerung oder
 * Anmeldung der Sondervorauszahlung; laut ERiC-Plugin checkUStVA darf je Nachricht nur einer davon stehen.
 */
export function anmeldungssteuern(year: number, dl: Datenlieferant, erstellungsdatum: Date | undefined, steuerfall: string[]): string[] {
  return [
    `<Anmeldungssteuern xmlns="http://finkonsens.de/elster/elsteranmeldung/ustva/v${year}" version="${year}">`,
    element("Erstellungsdatum", yyyymmdd(erstellungsdatum ?? new Date())),
    ...datenlieferantXml(dl),
    `<Steuerfall>`,
    ...steuerfall,
    `</Steuerfall>`,
    `</Anmeldungssteuern>`,
  ];
}

export function buildUstvaXml(input: UstvaXmlInput): string {
  return anmeldungXml(input, ustvaNutzdaten(input));
}

/** Umschlag der Datenart UStVA (ElsterAnmeldung) an das Finanzamt aus der Steuernummer */
export function anmeldungXml(
  input: Pick<UstvaXmlInput, "datenlieferant" | "test" | "herstellerId" | "steuernummer13" | "produktVersion">,
  nutzdaten: string[],
): string {
  const dl = input.datenlieferant;
  const lieferantKurz = `${dl.name}, ${dl.strasse}, ${dl.plz} ${dl.ort}`;
  return elsterXml(
    {
      verfahren: "ElsterAnmeldung",
      datenArt: "UStVA",
      testmerker: input.test ? TESTMERKER : undefined,
      herstellerId: input.herstellerId,
      datenlieferant: lieferantKurz,
    },
    [{ ticket: "1", empfaenger: { id: "F", wert: finanzamtsnummer(input.steuernummer13) }, produktVersion: input.produktVersion, nutzdaten }],
  );
}

/**
 * Datei für den XML-Import der Voranmeldung in Mein ELSTER (Formular „Umsatzsteuer-Voranmeldung“ › Datenübernahme ›
 * XML-Import). Laut Benutzeranleitung zum Hochladen von Formulardaten (Mein ELSTER, Hilfe „ustva_upload“) wird nur der
 * Inhalt der Nutzdaten hochgeladen, im Zeichensatz ISO-8859-15; Kz09 übernimmt Mein ELSTER nicht. Das Schema verlangt
 * Kz09 trotzdem, deshalb steht dort die Test-Hersteller-ID: Eine eigene Hersteller-ID ist für diesen Weg nicht nötig.
 */
export function buildUstvaUpload(input: Omit<UstvaNutzdatenInput, "herstellerId">): Uint8Array {
  const xml = [`<?xml version="1.0" encoding="ISO-8859-15" standalone="no"?>`, ...ustvaNutzdaten({ ...input, herstellerId: TEST_HERSTELLER_ID })].join("\n");
  return encodeIso885915(xml);
}
