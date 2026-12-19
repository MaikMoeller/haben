import {
  BELEGKATEGORIEN,
  EXPENSE_CATEGORIES,
  SELF_ASSESSED_TAX_KEYS,
  betraegeAusPositionen,
  formatDecimal,
  formatEuro,
  type BasisPoints,
  type Cents,
} from "@haben/core";
import { z } from "zod";
import { UserError } from "../../errors.ts";
import type { DocumentKind } from "../../storage.ts";
import { ABSCHLAG_HINWEIS, belegEinordnung, belegEinordnungSchema } from "./beleg-einordnung.ts";
import { decimalToCentsGerundet } from "./betrag-lesen.ts";
import { abrechnungLesen, abrechnungsRichtung, abrechnungSchema, mitMinusGedruckt, type AbrechnungMerker } from "./extraction-abrechnung.ts";
import { belegzeilen } from "./extraction-positionen.ts";

/*
 * Gemeinsamer Teil der KI-Auslesung für alle Anbieter: Schema der Antwort, Anweisung und die Umwandlung in Belegfelder
 * mit den Prüfungen von Beträgen, Daten und Summen. Die Anbieter (Anthropic, OpenAI-kompatibler Dienst) liefern nur
 * eine nach diesem Schema geprüfte Antwort.
 */

/** Festes Schema für die KI-Auslesung; Beträge als Dezimaltext, gerundet wird erst in toFields. */
export const extractionSchema = z.object({
  lieferant: z.string().nullable().describe("Name des Rechnungsstellers"),
  lieferantUstId: z.string().nullable().describe("USt-IdNr. des Rechnungsstellers, z. B. DE123456789"),
  // Nur als Vorschlag für den neuen Kontakt (#329, #330), nie am Beleg, die IBAN nie in einer Überweisung; ältere Antworten ohne die Felder gelten
  lieferantIban: z.string().nullable().default(null).describe("IBAN des Rechnungsstellers für die Zahlung, genau wie auf dem Beleg, sonst null"),
  lieferantIbanFundstelle: z
    .string()
    .nullable()
    .default(null)
    .describe("Wörtlicher kurzer Textausschnitt des Belegs, in dem diese IBAN steht, z. B. die Zeile mit der Bankverbindung"),
  lieferantStrasse: z.string().nullable().default(null).describe("Straße und Hausnummer des Rechnungsstellers, sonst null"),
  lieferantPlz: z.string().nullable().default(null).describe("Postleitzahl des Rechnungsstellers, sonst null"),
  lieferantOrt: z.string().nullable().default(null).describe("Ort des Rechnungsstellers, sonst null"),
  lieferantLand: z.string().nullable().default(null).describe("Ländercode des Rechnungsstellers, zwei Buchstaben nach ISO 3166-1 wie DE, sonst null"),
  lieferantEmail: z.string().nullable().default(null).describe("E-Mail-Adresse des Rechnungsstellers, z. B. für Rechnungen und Mahnungen, sonst null"),
  // Für die Erkennung eigener Ausgangsrechnungen (own-invoice.ts): Wer die Rechnung bekommt
  empfaenger: z.string().nullable().describe("Name des Rechnungsempfängers (Anschriftfeld)"),
  empfaengerUstId: z.string().nullable().describe("USt-IdNr. des Rechnungsempfängers, falls angegeben"),
  rechnungsnummer: z.string().nullable(),
  belegdatum: z.string().nullable().describe("Rechnungs- bzw. Belegdatum als YYYY-MM-DD"),
  leistungVon: z.string().nullable().default(null).describe("Erster Tag des Leistungszeitraums als YYYY-MM-DD, falls der Beleg ihn nennt"),
  leistungBis: z.string().nullable().default(null).describe("Letzter Tag des Leistungszeitraums als YYYY-MM-DD, falls der Beleg ihn nennt"),
  faelligAm: z.string().nullable().describe("Fälligkeitsdatum als YYYY-MM-DD, falls angegeben"),
  waehrung: z.string().describe("ISO-Währungscode, z. B. EUR"),
  istGutschrift: z.boolean().describe("true bei Gutschrift oder Rechnungskorrektur zu unseren Gunsten"),
  betraege: z
    .array(
      z.object({
        steuersatz: z.enum(["19", "7", "0"]),
        netto: z.string().describe("Nettobetrag zu diesem Steuersatz, Dezimalpunkt, z. B. 1234.50"),
        steuer: z.string().describe("Steuerbetrag zu diesem Steuersatz, Dezimalpunkt"),
        // #2485: Auf einer Rechnung stehen Leistungen und eine Gutschrift ohne Umsatzsteuer nebeneinander. Ein
        // Vorzeichen für den ganzen Beleg träfe die Gutschrift mit; die Vorsteuer wäre dann falsch. Das Feld trägt
        // das Vorzeichen des gebuchten Betrags, nicht das gedruckte. Fehlt es (ältere Antworten), entscheidet
        // istGutschrift. Die Bedingung hängt an den Zeilen, nicht am Beleg: istGutschrift beschreibt den Beleg als
        // Ganzes, auch wenn nur ein Teil davon eine Gutschrift ist. Sind alle Zeilen Gutschriften, sind alle minus;
        // sonst trägt jede Zeile ihr eigenes Vorzeichen.
        vorzeichen: z
          .enum(["plus", "minus"])
          .nullable()
          .default(null)
          .describe(
            "minus, wenn diese Zeile den gebuchten Betrag mindert (Gutschrift, Erstattung, Abzug), sonst plus; sind alle Zeilen des Belegs Gutschriften, sind alle Zeilen minus, auch wenn der Beleg sie positiv druckt; je Steuersatz eine Zeile, eine Gutschrift zum selben Satz wird vom Netto abgezogen",
          ),
      }),
    )
    .describe("Je Steuersatz eine Zeile; das Vorzeichen sagt, ob die Zeile den gebuchten Betrag mindert"),
  brutto: z.string().nullable().describe("Gesamtbetrag, Dezimalpunkt"),
  // Belegzeilen, wie sie auf dem Papier stehen (#1975). Ohne sie gilt weiter die Summe je Steuersatz.
  positionen: z
    .array(
      z.object({
        beschreibung: z.string().describe("Was auf der Zeile steht, kurz, z. B. Produkt- oder Leistungsname"),
        steuersatz: z.enum(["19", "7", "0"]),
        netto: z.string().describe("Nettobetrag dieser Zeile, Dezimalpunkt, z. B. 42.13"),
      }),
    )
    .nullable()
    .default(null)
    .describe(
      "Die erkennbaren Zeilen des Belegs; bei einer Abrechnung die Kostenzeilen des Zeitraums (Netto plus Steuer ergibt den Aufwand, nicht den Saldo); null, wenn der Beleg keine Zeilen erkennen lässt",
    ),
  // Abrechnung über einen Zeitraum mit Vorauszahlungen (#3005): die drei Zeilen, aus denen sich der Betrag ergibt
  abrechnung: abrechnungSchema,
  kategorie: z.enum(BELEGKATEGORIEN),
  // § 13b steht als Hinweis auf dem Beleg; die Wahl am Beleg bleibt bestehen und geht vor
  reverseCharge: z
    .enum(SELF_ASSESSED_TAX_KEYS)
    .nullable()
    .default(null)
    .describe(
      "Steuerbehandlung nach § 13b, wenn der Beleg sie nennt: eu (EU-Ausland), drittland (Drittes Land), bau (Bauleistung eines Unternehmers in Deutschland), ig_erwerb (Ware aus der EU), sonst null",
    ),
  hinweis: z.string().nullable().describe("Kurzer Hinweis, wenn etwas unklar oder unleserlich ist"),
  // Beilagen und Vertragsbestätigungen (#2353, #3007): Ältere Antworten ohne die Felder gelten als Beleg
  ...belegEinordnungSchema,
});

/** Antwort nach dem Schema; die Felder mit Vorgabe (IBAN-Vorschlag) dürfen fehlen */
export type Extraction = z.input<typeof extractionSchema>;

export interface ExtractedFields {
  supplierName: string;
  supplierUstId: string;
  invoiceNumber: string;
  documentDate: string | null;
  dueDate: string | null;
  /** Leistungszeitraum aus dem Beleg (#693); „ausgeführt am“ ist der letzte Tag */
  serviceFrom?: string | null;
  serviceTo?: string | null;
  currency: string;
  category: (typeof BELEGKATEGORIEN)[number];
  /** § 13b aus dem Beleg, nur als Vorschlag; eine Wahl am Beleg gilt weiter */
  reverseCharge?: (typeof SELF_ASSESSED_TAX_KEYS)[number] | null;
  /** Die KI liest 19, 7 und 0 %; eine E-Rechnung auch einen eigenen Satz (#696) */
  amounts: { taxRate: BasisPoints; net: Cents; tax: Cents }[];
  /**
   * Belegzeilen, wenn die Auslesung sie erkannt hat (#1975); ohne sie gilt eine Position je Steuersatz.
   * Die Steuer je Zeile rechnet Haben aus dem Netto, sie steht nicht auf dem Beleg.
   */
  positionen?: { description: string; taxRate: BasisPoints; net: Cents }[];
  /**
   * Abrechnung über einen Zeitraum (#3005, documents.abrechnung): die drei Zeilen, die Kostensumme und der Betrag. Die
   * Positionen sind dann die Kosten des Zeitraums, nicht die Buchungsgrundlage — ohne den Merker wäre das nach dem
   * Speichern nicht mehr zu erkennen.
   */
  abrechnung?: AbrechnungMerker | null;
  /** Gesamt laut Beleg in Belegwährung (#1975, documents.stated_gross); null, wenn der Beleg keins nennt oder es nicht lesbar ist */
  statedGross?: Cents | null;
  /** Laut KI gar kein Beleg (#2353): kein Vorschlag für Kategorie und Bezahlung, in der Liste „Kein Beleg?“ */
  keinBeleg?: boolean;
  warnings: string[];
}

/** Antwort eines Anbieters: geprüft nach dem Schema, dazu Hinweise aus der Vorbereitung (z. B. gekürzte Seiten) */
export interface ProviderResult {
  extraction: Extraction;
  warnings: string[];
}

/**
 * Meldung für den Beleg. `reason` ist ein kurzer Code für das Server-Log: Er enthält nie Beleginhalte oder Schlüssel,
 * die Meldung selbst geht nur an den Beleg.
 */
export class ExtractionError extends UserError {
  readonly reason: string;

  constructor(message: string, reason = "auslesung") {
    super(message);
    this.reason = reason;
  }
}

const CATEGORY_LIST = BELEGKATEGORIEN.map((key) => `- ${key}: ${EXPENSE_CATEGORIES[key].label}`).join("\n");

export const EXTRACTION_INSTRUCTIONS = `Du liest Eingangsbelege (Rechnungen, Quittungen) eines deutschen Freiberuflers für die Buchhaltung aus.
Gib nur zurück, was auf dem Beleg steht; rate keine Beträge oder Nummern. Fehlt eine Angabe, setze null.
Beträge gibst du mit zwei Nachkommastellen an, so wie sie auf dem Beleg stehen; rechne sie nicht nach.
Die IBAN des Rechnungsstellers nur, wenn sie als dessen Bankverbindung auf dem Beleg steht, nicht die des Empfängers oder aus einem Lastschrifttext; dazu den Textausschnitt, in dem sie steht.
Die Anschrift des Rechnungsstellers (Straße mit Hausnummer, Postleitzahl, Ort, Ländercode nach ISO 3166-1) und seine E-Mail-Adresse nur, wenn sie als dessen Angaben auf dem Beleg stehen, nicht die des Empfängers; fehlt eine Angabe, setze null.
Weise die Beträge je Umsatzsteuersatz (19, 7 oder 0 %) aus. Wenn der Beleg nur einen Bruttobetrag und den Steuersatz nennt, rechne als Ausnahme Netto und Steuer daraus, auf zwei Nachkommastellen gerundet.
Jede Betragszeile trägt ihr eigenes Vorzeichen: eine Gutschrift, eine Erstattung oder ein Abzug mindert den Betrag und bekommt vorzeichen: minus, alle anderen plus. Sind alle Zeilen des Belegs Gutschriften, sind alle Zeilen minus, auch wenn der Beleg sie positiv druckt; steht eine Gutschrift neben einer Leistung, trägt die Leistung plus und die Gutschrift minus. Das gilt je Steuersatz: stehen eine Leistung und eine Gutschrift mit demselben Steuersatz auf dem Beleg, führe sie in einer Zeile, zieh die Gutschrift vom Netto ab und lass die Zeile das Vorzeichen des Ergebnisses tragen. Steht auf einer Rechnung eine Position ohne ausgewiesene Umsatzsteuer (Gutschrift, Leistung Dritter) neben Zeilen mit Steuer, führe sie als eigene Zeile zu 0 % auf: eine Gutschrift mit vorzeichen: minus, eine Leistung mit plus; stehen beide ohne Umsatzsteuer da, saldiere sie in der einen Zeile zu 0 % mit dem Vorzeichen des Ergebnisses. Sie mindert oder erhöht den Aufwand, berührt die Vorsteuer aber nicht.
Trage außerdem die Zeilen des Belegs in positionen ein, so wie sie dastehen: je Zeile eine kurze Beschreibung (Produkt- oder Leistungsname), den Steuersatz und den Nettobetrag dieser Zeile. Die Zeilen eines Steuersatzes müssen zusammen genau den Nettobetrag ergeben, den du für diesen Satz in betraege nennst; weicht es ab, prüfe die Zeilen noch einmal. Stehen in einem Satz eine Leistung und eine Gutschrift mit demselben Steuersatz, trage sie hier als eine Zeile mit dem saldierten Betrag ein; eine Position ohne ausgewiesene Umsatzsteuer gehört nicht dazu, führe sie als eigene Zeile zu 0 % auf, auch wenn sie zwischen den Zeilen einer Leistung mit Steuer steht. Ordne also erst jede Zeile nach dem Beleg ihrem Satz zu und saldiere dann je Satz, auch zu 0 %: eine Leistung Dritter und eine Gutschrift, beide ohne Umsatzsteuer, ergeben eine Zeile zu 0 %. Lässt der Beleg keine Zeilen erkennen (etwa nur eine Summe), setze positionen auf null und fülle nur betraege. Steht auf dem Beleg ein Abschlagsplan mit gleich hohen Raten (etwa „12 Abschläge“, „monatlich“, „Menge × Betrag“), trage jede Rate als eigene Zeile in positionen ein, mit dem Netto dieser einen Rate und demselben Steuersatz; die Zeilen ergeben zusammen die Jahressumme. Nenne in betraege das Netto der Jahressumme und in brutto die Summe aller Raten, nicht die einzelne Rate. Erfinde keine Zeilen, um eine Summe zu treffen.
Bei einer Abrechnung über einen Zeitraum (Jahresabrechnung, Betriebskosten-, Nebenkosten- oder Abschlagsabrechnung) trage die Zeilen in abrechnung ein: die Kosten des Zeitraums als aufwand, die geleisteten Vorauszahlungen und Abschläge je Zeile in zahlungen und den Saldo, den der Beleg selbst nennt (Guthaben, Nachzahlung, Restbetrag), ohne Minus; nur bei einem Storno nimmst du das gedruckte Minus auch an aufwand, zahlungen und saldo mit. Sonst setze abrechnung auf null. Als betraege und als brutto nimm bei einer solchen Abrechnung den Saldo, nicht die Kosten, sonst zählen die Abschläge doppelt. Die Kostenzeilen trägst du trotzdem in positionen ein, je Kostenart eine Zeile mit Beschreibung, Steuersatz und Nettobetrag, so wie der Beleg sie druckt; für sie gilt die Summenregel aus positionen nicht, denn sie ergeben zusammen den Aufwand des Zeitraums und nicht den Saldo — Netto plus Steuer der Zeilen muss den Aufwand ergeben. Nennt der Beleg nur eine Kostensumme ohne einzelne Kostenarten, setze positionen auf null. Bei einer Abrechnung lass istGutschrift false und setze das Vorzeichen nicht am Belegkopf: der Rechenweg aus Aufwand und Zahlungen entscheidet, ob der Saldo ein Guthaben (minus) oder eine Nachzahlung (plus) ist. Ein Storno druckt die Beträge mit Minus — nimm es dann an aufwand, zahlungen und saldo mit, und die Richtung kehrt sich um.
Wähle die passende Ausgabenkategorie:
${CATEGORY_LIST}
Steht ein Reverse-Charge-Hinweis auf dem Beleg (Steuerschuldnerschaft des Leistungsempfängers, Art. 196 MwStSystRL, „0 % USt. ausgewiesen“, „reverse charge“), dann setze reverseCharge: eu bei einem Rechnungssteller im EU-Ausland, drittland bei einem Dritten Land, ig_erwerb bei Ware aus der EU, bau bei einem Rechnungssteller in Deutschland, der eine Bauleistung abrechnet (Hinweis auf § 13b UStG, etwa Montage, Einbau, Abbruch oder Reparatur an einem Gebäude). Die Beträge bleiben wie auf dem Beleg, also mit 0 % USt.; Haben rechnet die Steuer aus dem Netto. Wähle für sonstige Leistungen in diesem Fall fremdleistung statt sonstiges.
Beschreibe Unklarheiten kurz im Feld hinweis.
Ist das Dokument gar keine Rechnung und kein Beleg, etwa Allgemeine Geschäftsbedingungen, eine Widerrufsbelehrung, ein Angebot, ein Katalog oder Werbung, ein Lieferschein oder eine Zustellbestätigung ohne Beträge oder das Prüfprotokoll zu einer E-Rechnung, dann setze keinBeleg auf true und nenne in hinweis in einem Satz, was es ist. Kündigt ein Anschreiben nur eine künftige Zahlung an (Abschlag, Rate, Vorschreibung) und rechnet keine Leistung ab, etwa eine Vertragsbestätigung, ein Willkommensschreiben oder ein Abschlagsplan ohne Entgelt und ohne ausgewiesene Steuer, dann setze kuenftigeForderung auf true; nennt ein Abschlagsplan dagegen ein Entgelt und die darauf entfallende Steuer, setze kuenftigeForderung auf false: Er ist die Rechnung über die Abschläge (§ 14 Abs. 4 UStG mit § 31 Abs. 1 UStDV) und bleibt ein Beleg, auch ohne eigene Rechnungsnummer; nennt er ein Entgelt, aber keine Steuer (etwa als Kleinunternehmer), entscheidet die eigene Rechnungsnummer: mit eigener Nummer false, ohne sie true; Setze abschlagszahlung auf true, wenn das Dokument einen Abschlag oder eine Vorauszahlung auf eine noch nicht erbrachte Leistung nennt oder ankündigt, auch ein Abschlagsplan mit Entgelt und ausgewiesener Steuer oder ein Anschreiben zum ersten Abschlag, und auf false, wenn es eine erbrachte Leistung abrechnet (Jahres- oder Schlussrechnung, Lieferung, Arbeitszeit) oder eine Ratenzahlung über eine erbrachte Lieferung ist; abschlagszahlung trägt nur den Hinweis am Beleg und ändert die Einordnung nicht; eine Abschlagsrechnung ist ebenso ein Beleg: Sie rechnet eine Leistung ab und trägt ein Rechnungsdatum, auch wenn sie die Vertrags- oder Kundennummer zusätzlich druckt. Eine Vertrags-, Kunden-, Zähler- oder Geschäftsnummer ist keine Rechnungsnummer: Setze rechnungsnummer nur, wenn der Beleg sie als Rechnungsnummer druckt, sonst null und die Nummer in die Liste vertragsnummer; trage dort alle Vertrags-, Kunden-, Zähler- und Geschäftsnummern ein, die das Dokument nennt, jede so, wie sie gedruckt steht; druckt ein Anschreiben eine Nummer nur als Referenz, obwohl es keine Leistung abrechnet und kein Rechnungsdatum trägt, ist das keine Rechnungsnummer; das Datum eines Anschreibens ist kein Belegdatum. Jede Rechnung, Quittung, Gutschrift und jeder Kassenbon ist ein Beleg, auch eine Rechnung, die der Empfänger selbst ausgestellt hat.`;

/** Anfang des Hinweises am Beleg, wenn die KI ein Dokument nicht für einen Beleg hält (#2353) */
export const KEIN_BELEG_HINWEIS = "Laut KI kein Beleg";

export const EXTRACTION_REQUEST = "Lies diesen Beleg aus.";

/** Was die KI lesen kann: PDF oder ein Bild; HEIC und XML nicht */
export type ReadableKind = "pdf" | "jpeg" | "png" | "webp";

export function readableKind(kind: DocumentKind): ReadableKind {
  if (kind === "pdf" || kind === "jpeg" || kind === "png" || kind === "webp") return kind;
  throw new ExtractionError("Dieses Dateiformat kann die KI nicht lesen. Bitte als PDF, JPEG oder PNG hochladen.", "format");
}

/** Nur echte Kalenderdaten, 2025-13-45 fällt weg */
const isoDate = (value: string | null) => (value && z.iso.date().safeParse(value).success ? value : null);

/**
 * Vorzeichen anwenden, ohne −0 zu erzeugen: `-1 * 0` ergibt in JavaScript −0, und −0 verhält sich in Vergleichen
 * und Prüfungen anders als 0.
 */
const mitVorzeichen = (cents: Cents, sign: number): Cents => (cents === 0 ? 0 : sign * Math.abs(cents));

// Die Betragsparser stehen in betrag-lesen.ts (#3005: die Abrechnungsregel liest dieselben Zahlen); hier nur noch
// weitergereicht, weil `extraction.ts` sie als Teil der Auslesung exportiert
export { decimalToCents, decimalToCentsGerundet } from "./betrag-lesen.ts";

/**
 * Liest die Betragszeilen der Antwort: Beträge, Rundung und das Vorzeichen jeder Zeile (#2485). Fehlt `vorzeichen`
 * (ältere Antworten), gilt das Vorzeichen des Belegkopfs; `ohneVorzeichen` zählt die gelesenen Zeilen ohne Feld, damit
 * `toFields` den Rückfall melden kann.
 */
function betraegeLesen(
  extraction: Extraction,
  betrag: (cents: Cents) => string,
  warnings: string[],
): { amounts: ExtractedFields["amounts"]; ohneVorzeichen: number } {
  // Vorzeichen für den Belegkopf (Zahlungsrichtung, Gesamtbetrag); die Beträge tragen ihr eigenes (#2485)
  const belegSign = extraction.istGutschrift ? -1 : 1;
  let ohneVorzeichen = 0;
  const amounts = extraction.betraege.flatMap((row) => {
    const net = decimalToCentsGerundet(row.netto);
    const tax = decimalToCentsGerundet(row.steuer);
    if (net === null || tax === null) {
      warnings.push(`Betrag zu ${row.steuersatz} % nicht lesbar`);
      return [];
    }
    if (net.gerundet || tax.gerundet) {
      warnings.push(`Betrag zu ${row.steuersatz} % mit mehr als zwei Nachkommastellen: netto ${betrag(net.cents)}, Steuer ${betrag(tax.cents)}, gerundet`);
    }
    // Fehlt das Vorzeichen (ältere Antworten oder null), gilt der Belegkopf für alle Zeilen wie bisher
    if (row.vorzeichen == null) ohneVorzeichen += 1;
    const zeilenSign = row.vorzeichen == null ? belegSign : row.vorzeichen === "minus" ? -1 : 1;
    // Ein gedrucktes Minus geht in `mitVorzeichen` verloren (Math.abs); die Richtungsprüfung könnte es dann nicht mehr
    // sehen, weil das Vorzeichen vorher normalisiert wurde. Aus einer als Gutschrift gelesenen Zeile würde still eine
    // Leistung. Deshalb hier melden, solange das gedruckte Vorzeichen noch da ist (#2485).
    if (row.vorzeichen == null && (net.cents < 0 || tax.cents < 0)) {
      warnings.push(`Betrag zu ${row.steuersatz} % steht mit Minus, aber ohne vorzeichen: gebucht wird nach der Richtung des Belegs`);
    }
    // Ein gedrucktes Minus neben `vorzeichen: plus` widerspricht sich. Gebucht würde es positiv, weil das Feld gilt —
    // die Zeile stünde damit gegen den Beleg, und niemand sähe es. Der umgekehrte Fall (positiv gedruckt, Feld minus)
    // ist der Normalfall auf einer Gutschrift und bleibt ohne Hinweis.
    if (row.vorzeichen === "plus" && (net.cents < 0 || tax.cents < 0)) {
      warnings.push(`Betrag zu ${row.steuersatz} % steht mit Minus, trägt aber vorzeichen: plus`);
    }
    return [
      {
        taxRate: (Number(row.steuersatz) * 100) as 1900 | 700 | 0,
        net: mitVorzeichen(net.cents, zeilenSign),
        tax: mitVorzeichen(tax.cents, zeilenSign),
      },
    ];
  });
  return { amounts, ohneVorzeichen };
}

/**
 * Meldet den Rückfall auf den Belegkopf (#2485): Zeilen ohne `vorzeichen` folgen der Richtung des Belegs, und die
 * Vorsteuer kann kippen — auf einer Gutschrift wird eine Leistung minus, auf einer als Rechnung gelesenen Rechnung
 * trägt eine Gutschriftzeile Plus. Ohne Gesamtbetrag fehlt dort die Gegenprobe und der Hinweis steht; liegt er vor, dann
 * entscheidet die Zeilensumme: ergibt sie ihn, trägt jede Zeile ihr Vorzeichen richtig, und der Hinweis bleibt aus
 * (sonst wäre die reine Rechnung der Fehlalarm). Passt sie nicht, kommt er neben dem Hinweis zur abweichenden Summe.
 * Das Feld darf nur an einem Teil der Zeilen fehlen; der Hinweis nennt dann die Zahl. Eine einzige Betragszeile ist
 * unschädlich.
 */
function rueckfallHinweis(belegSign: 1 | -1, gross: Cents | null, sum: Cents, anzahl: number, ohneVorzeichen: number): string | null {
  if (anzahl < 2 || ohneVorzeichen === 0) return null;
  const alle = ohneVorzeichen >= anzahl;
  if (belegSign === -1) {
    return alle
      ? "Vorzeichen der Zeilen fehlt: alle Beträge wurden nach dem Beleg gerichtet"
      : `Vorzeichen der Zeilen fehlt bei ${ohneVorzeichen} von ${anzahl} Beträgen: dort gilt das Vorzeichen des Belegs`;
  }
  // Auf einer Rechnung zählt das Vorzeichen mit: Ein negativ gedruckter Gesamtbetrag (−288,00 €) passt nicht zu
  // positiven Zeilen (+288,00 €), sonst kippte eine als Rechnung gelesene Gutschrift ohne Hinweis.
  if (gross !== null && sum === gross) return null;
  const betroffen = alle ? "alle Beträge" : `${ohneVorzeichen} von ${anzahl} Beträgen`;
  return `Vorzeichen der Zeilen fehlt: ${betroffen} folgen der Richtung des Belegs. Steht eine Gutschriftzeile auf einer Rechnung, kann die Vorsteuer kippen — bitte am Beleg prüfen`;
}

/** Wandelt die Modellantwort in Belegfelder um und prüft die Summen. */
export function toFields(extraction: Extraction): ExtractedFields {
  // Beleg oder nicht (#2353, #3007, #3011): Vertragsbestätigung ohne Rechnungsnummer ist keiner, Vertragsnummer keine
  const { keinBeleg, rechnungsnummer, angekuendigterAbschlag } = belegEinordnung(extraction);
  const warnings: string[] = angekuendigterAbschlag ? [ABSCHLAG_HINWEIS] : [];
  // Vorzeichen für den Belegkopf (Zahlungsrichtung, Gesamtbetrag); die Beträge tragen ihr eigenes (#2485)
  const belegSign = extraction.istGutschrift ? -1 : 1;
  // „€“ oder „Euro“ statt des Codes ist trotzdem Euro
  const code = extraction.waehrung.trim().toUpperCase();
  const currency = code === "€" || code === "EURO" ? "EUR" : code.slice(0, 10);
  const betrag = (cents: Cents) => (currency === "EUR" ? formatEuro(cents) : `${formatDecimal(cents)} ${currency}`);
  const gelesen = betraegeLesen(extraction, betrag, warnings);
  const grossBetrag = extraction.brutto ? decimalToCentsGerundet(extraction.brutto) : null;
  // Abrechnung über einen Zeitraum (#3005): Der Beleg trägt nur die Differenz aus Aufwand und Zahlungen; das Vorzeichen
  // folgt dem Rechenweg, ein Guthaben bucht negativ. `null` heißt: es bleibt bei der gelesenen Zeile
  const abrechnung = abrechnungLesen(extraction.abrechnung, { amounts: gelesen.amounts }, betrag, warnings);
  const amounts = abrechnung?.amounts ?? gelesen.amounts;
  const gross = abrechnung?.gross ?? grossBetrag?.cents ?? null;
  const richtung = abrechnung?.richtung ?? belegSign;
  const ohneVorzeichen = abrechnung ? 0 : gelesen.ohneVorzeichen;
  // Welches Vorzeichen eine Betragszeile trägt, gilt auch für ihre Belegzeilen (#1975): sonst passten die Zeilen
  // nicht mehr zur Summe, und die Gegenprobe unten würde eine richtige Auslesung verwerfen. Das gilt je Steuersatz,
  // nicht je Belegzeile: stehen in einem Satz eine Leistung und ein Abzug (Rabatt, Gutschrift), trägt der Saldo das
  // Vorzeichen, und die Gegenprobe verwirft die Belegzeilen. Das ist der Stand vor diesem Beitrag und bleibt so;
  // die Beträge selbst sind richtig.
  const vorzeichenJeSatz = new Map<number, number>();
  for (const a of amounts) {
    // Zwei Betragszeilen desselben Satzes kann das Formular nicht speichern („Jeder Steuersatz nur einmal"), und hier
    // gewinnt still die letzte. Wer beides liefert, meint meist zwei Zeilen; das gehört an die Antwort zurück.
    if (vorzeichenJeSatz.has(a.taxRate)) {
      warnings.push(`Steuersatz ${a.taxRate / 100} % steht zweimal in den Beträgen: bitte in einer Zeile zusammenfassen`);
    }
    vorzeichenJeSatz.set(a.taxRate, a.net < 0 || a.tax < 0 ? -1 : 1);
  }
  // § 13b nur als Vorschlag; die Beträge bleiben wie auf dem Beleg. Ob er gilt und welcher Satz dann statt 0 % steht,
  // entscheidet applyFields in documents.ts (nicht bei einer eigenen Ausgangsrechnung)
  const supplierUstId = extraction.lieferantUstId?.replace(/\s/g, "").toUpperCase().slice(0, 20) ?? "";
  // Kein Vorschlag, wenn der Beleg Steuer ausweist (§ 14a Abs. 5 UStG: bei § 13b keine). Eine Bauleistung im Inland (§ 13b
  // Abs. 2 Nr. 4, #1934) kommt aus Deutschland, die übrigen Fälle (EU-Ausland, Drittland, Erwerb) nicht
  const ausDeutschland = supplierUstId.startsWith("DE");
  const vorgeschlagen = extraction.reverseCharge ?? null;
  const passtZumLand = vorgeschlagen === "bau" ? ausDeutschland || supplierUstId === "" : !ausDeutschland;
  const reverseCharge = amounts.some((a) => a.tax !== 0) || !passtZumLand ? null : vorgeschlagen;
  // Angegeben, aber nicht lesbar: etwa genau drei Nachkommastellen oder ein Betrag über der Obergrenze (#1922). Ohne diesen Hinweis fiele die
  // Summenprüfung still weg und niemand erführe, dass der gedruckte Gesamtbetrag nicht übernommen wurde. Bei einer
  // Abrechnung kommt der Betrag aus dem Rechenweg, dann betrifft der gelesene Gesamtbetrag nur noch die Auslesung
  if (!abrechnung && extraction.brutto?.trim() && grossBetrag === null) {
    warnings.push("Gesamtbetrag nicht lesbar");
  }
  if (!abrechnung && grossBetrag?.gerundet) {
    warnings.push(`Gesamtbetrag mit mehr als zwei Nachkommastellen, auf ${betrag(grossBetrag.cents)} gerundet`);
  }
  const sum = amounts.reduce((total, a) => total + a.net + a.tax, 0);
  if (gross !== null && Math.abs(sum) !== Math.abs(gross)) {
    warnings.push("Summe aus Netto und Steuer weicht vom Gesamtbetrag ab");
  }
  // Die Summe der Beträge muss die Richtung tragen, in die der Beleg bucht (#2485). Bei einer Gutschrift ist das Minus,
  // auch wenn der Beleg den Gesamtbetrag positiv druckt; wer die Zeilen dann mit Plus liefert, kehrt die Buchung um und
  // bekäme sonst still eine Vorsteuer mit falschem Vorzeichen. Bei einer Abrechnung entscheidet der Rechenweg (#3005):
  // ein Guthaben bucht negativ, obwohl der Beleg selbst keine Gutschrift ist.
  if (sum !== 0 && Math.sign(sum) !== richtung) {
    warnings.push("Die Beträge laufen gegen die Richtung des Belegs");
  }
  // Antwortet das Modell ohne Vorzeichen, gilt der Belegkopf für die betroffenen Zeilen (Regeln in `rueckfallHinweis`)
  const rueckfall = rueckfallHinweis(belegSign, gross, sum, amounts.length, ohneVorzeichen);
  if (rueckfall) warnings.push(rueckfall);
  if (currency !== "EUR") warnings.push(`Währung ${currency}: bitte den Umrechnungskurs eintragen`);
  const hinweis = extraction.hinweis?.trim().slice(0, 500) ?? "";
  if (!keinBeleg && hinweis) warnings.push(hinweis);
  // Belegzeilen (#1975): nur übernehmen, wenn jede Zeile lesbar ist und zu dem passt, was der Beleg ausweist — bei einem
  // gewöhnlichen Beleg die Summe je Steuersatz, bei einer Abrechnung der Aufwand des Zeitraums (#3005, extraction-positionen.ts)
  const zeilen = belegzeilen(extraction.positionen, {
    betrag,
    vorzeichen: (rate) => vorzeichenJeSatz.get(rate) ?? belegSign,
    amounts,
    abrechnung: abrechnung ? { aufwand: abrechnung.merker.aufwand, kostenSign: mitMinusGedruckt(extraction.abrechnung?.aufwand) ? -1 : 1 } : null,
    warnings,
  });
  // Was der Beleg sich merkt (#3005): die drei Zeilen und die Summe der Kostenpositionen. Ohne gelesene Zeilen bleibt die
  // Kostensumme der Aufwand — dann gibt es keine Aufstellung, gegen die die Maske sie halten könnte. Die Steuer je Satz
  // kommt aus der Summe des Satzes, nicht aus je Zeile gerundeter Steuer (`betraegeAusPositionen`, dieselbe Rechnung wie
  // beim Buchen und in der Maske): Vier Zeilen zu 19 % mit 266,83 € Netto ergeben 317,53 €, nicht 317,54 €, und die
  // angezeigte Kostensumme bleibt die Zahl, die der Beleg nennt.
  const gemerkt: AbrechnungMerker | null = abrechnung
    ? {
        ...abrechnung.merker,
        kostensumme:
          zeilen === null ? abrechnung.merker.aufwand : Math.abs(betraegeAusPositionen(zeilen).reduce<Cents>((total, satz) => total + satz.net + satz.tax, 0)),
      }
    : null;
  // Summieren sich die Betragszeilen zu null, trägt keine von ihnen eine Richtung: dann entscheidet der Rechenweg der
  // Abrechnung, nicht das Kennzeichen „Gutschrift zu unseren Gunsten“ (#3062). Ohne Abrechnung bleibt es beim Belegkopf.
  const kopfRichtung = sum === 0 ? (abrechnungsRichtung(extraction.abrechnung) ?? belegSign) : Math.sign(sum);
  // Längen wie im Beleg-Formular (documentInputSchema)
  return {
    supplierName: extraction.lieferant?.trim().slice(0, 200) ?? "",
    supplierUstId,
    invoiceNumber: rechnungsnummer,
    documentDate: isoDate(extraction.belegdatum),
    dueDate: isoDate(extraction.faelligAm),
    serviceFrom: isoDate(extraction.leistungVon ?? null),
    serviceTo: isoDate(extraction.leistungBis ?? null),
    currency,
    category: extraction.kategorie,
    reverseCharge,
    amounts,
    ...(zeilen === null ? {} : { positionen: zeilen }),
    abrechnung: gemerkt,
    // Mit dem Vorzeichen aus `kopfRichtung` (#2485; bei Nullsumme der Rechenweg, #3062); `mitVorzeichen`, damit ein
    // Gesamtbetrag von 0 nicht als −0 herauskommt.
    statedGross: gross === null ? null : mitVorzeichen(gross, kopfRichtung),
    keinBeleg,
    // Kein Beleg (#2353): nur der Grund. Hinweise zu Beträgen, Währung und Zeilen beträfen Werte, die bei einer Beilage
    // nicht gespeichert werden (ohneBelegdaten); die Felder bleiben trotzdem, wie die KI sie las, denn die Erkennung eigener
    // Ausgangsrechnungen braucht Nummer und Betrag. Hinweise des Anbieters zur Eingabe (gekürztes PDF) stellt extractDocument davor
    warnings: keinBeleg ? [hinweis ? `${KEIN_BELEG_HINWEIS}: ${hinweis}` : KEIN_BELEG_HINWEIS] : warnings,
  };
}
