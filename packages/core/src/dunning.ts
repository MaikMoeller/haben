import { BASE_RATE_LIMITS } from "./base-rate.ts";
import { type Belegart, belegartWorte } from "./belegart.ts";
import { amountError, type BasisPoints, type Cents, formatEuro, parseEuro } from "./money.ts";
import { formatPercent, parsePercent } from "./skonto.ts";

/** Mahnstufen; nach der letzten Mahnung bleibt nur Inkasso oder Mahnbescheid */
export const DUNNING_LEVELS = {
  1: { title: "Zahlungserinnerung", label: "Zahlungserinnerung" },
  2: { title: "Mahnung", label: "1. Mahnung" },
  3: { title: "Letzte Mahnung", label: "Letzte Mahnung" },
} as const;

export type DunningLevel = 1 | 2 | 3;

/** Anrede am Anfang der Vorschläge; sie gehört zur Einleitung und lässt sich dort ändern oder löschen */
export const DUNNING_SALUTATION = "Sehr geehrte Damen und Herren,";

/** Höchste Länge von Einleitung und Schluss, wie bei den Textbausteinen */
const MAX_TEXT = 2000;

/** Anfang einer selbst geschriebenen Anrede, auch hinter Auszeichnungszeichen; `\s` umfasst das geschützte Leerzeichen */
const OWN_SALUTATION = /^[\s*_]*((sehr\s+)?geehrte|werte|guten\s+(tag|morgen|abend)|hallo|liebe|moin|servus|grüß)/i;

/**
 * Einleitung aus der Zeit, als Haben die Anrede selbst davor setzte: Sie steht danach im Text. Eine eigene Anrede bleibt
 * die einzige, und ein Text, der damit zu lang würde, bleibt wie er ist. Dieselbe Regel wie die Migration
 * `mahnung_anrede_in_einleitung`.
 */
export function withDunningSalutation(intro: string): string {
  const text = `${DUNNING_SALUTATION}\n${intro}`;
  return OWN_SALUTATION.test(intro) || text.length > MAX_TEXT ? intro : text;
}

/**
 * Anrede und Rest der Einleitung für das Blatt: Beginnt sie mit der vorgeschlagenen Anrede in einer eigenen Zeile, geht die
 * als eigener Absatz an die Vorlagen (Feld `salutation`), so bleiben auch eigene Layouts wie vor #355. Eine andere Anrede
 * bleibt in der Einleitung: Ein eigenes Layout muss `salutation` nicht drucken, dort ginge sie sonst verloren.
 */
export function splitDunningSalutation(intro: string): { salutation: string; intro: string } {
  const [first, ...lines] = intro.split("\n");
  const rest = lines.join("\n");
  return first?.trimEnd() === DUNNING_SALUTATION && /^\S/.test(rest) ? { salutation: DUNNING_SALUTATION, intro: rest } : { salutation: "", intro };
}

type DunningTexts = Record<DunningLevel, { intro: string; closing: string }>;

const GEGENSTANDSLOS = "Sollten Sie die Zahlung inzwischen veranlasst haben, betrachten Sie dieses Schreiben bitte als gegenstandslos.";
const GERICHTLICH =
  "Geht die Zahlung nicht fristgerecht ein, werden wir ohne weitere Ankündigung gerichtliche Schritte einleiten. Die dadurch entstehenden Kosten gehen zu Ihren Lasten.";

/** Bei einer Ratenzahlung (#4065) ist nicht die ganze Rechnung überfällig: Die Texte nennen nur, was an Raten fehlt */
function ratenTexts(eine: boolean): DunningTexts {
  return {
    1: {
      intro: withDunningSalutation(
        `sicher ist es Ihrer Aufmerksamkeit entgangen: Aus der vereinbarten Ratenzahlung ${eine ? "ist die unten genannte Rate" : "sind die unten genannten Raten"} noch offen. Wir bitten Sie, den fehlenden Betrag bis zum genannten Datum zu überweisen.`,
      ),
      closing: GEGENSTANDSLOS,
    },
    2: {
      intro: withDunningSalutation(
        `leider haben wir auf unsere Zahlungserinnerung keinen Zahlungseingang erhalten. Bitte überweisen Sie ${eine ? "die fehlende Rate" : "die fehlenden Raten"} einschließlich der unten aufgeführten Kosten bis zum genannten Datum.`,
      ),
      closing: GEGENSTANDSLOS,
    },
    3: {
      intro: withDunningSalutation(
        `trotz Zahlungserinnerung und Mahnung ${eine ? "ist die unten genannte Rate" : "sind die unten genannten Raten"} aus der vereinbarten Ratenzahlung weiterhin offen. Wir fordern Sie letztmalig auf, den Gesamtbetrag bis zum genannten Datum zu überweisen.`,
      ),
      closing: GERICHTLICH,
    },
  };
}

/**
 * Vorschläge für Einleitung und Schluss je Stufe; im Formular änderbar. Zu einer erhaltenen Gutschrift nennen sie diese
 * (#3744), mit `raten` fehlenden Raten diese
 */
export const dunningTexts = (art: Belegart, raten = 0): DunningTexts => (raten > 0 ? ratenTexts(raten === 1) : rechnungTexts(art));

const rechnungTexts = (art: Belegart): DunningTexts => ({
  1: {
    intro: withDunningSalutation(
      `sicher ist es Ihrer Aufmerksamkeit entgangen: Für die folgende ${belegartWorte(art).wort} konnten wir noch keinen Zahlungseingang feststellen. Wir bitten Sie, den offenen Betrag bis zum genannten Datum zu überweisen.`,
    ),
    closing: GEGENSTANDSLOS,
  },
  2: {
    intro: withDunningSalutation(
      "leider haben wir auf unsere Zahlungserinnerung keinen Zahlungseingang erhalten. Bitte überweisen Sie den offenen Betrag einschließlich der unten aufgeführten Kosten bis zum genannten Datum.",
    ),
    closing: GEGENSTANDSLOS,
  },
  3: {
    intro: withDunningSalutation(
      `trotz Zahlungserinnerung und Mahnung ist die folgende ${belegartWorte(art).wort} weiterhin offen. Wir fordern Sie letztmalig auf, den Gesamtbetrag bis zum genannten Datum zu überweisen.`,
    ),
    closing: GERICHTLICH,
  },
});

export const DUNNING_TEXTS = dunningTexts("rechnung");

/** Zinssatz über dem Basiszinssatz (§ 288 BGB) in Basispunkten: Geschäftskunden 9, Verbraucher 5 Prozentpunkte */
export const DEFAULT_INTEREST_MARKUP = { geschaeftskunde: 900, verbraucher: 500 } as const;

export type CustomerType = keyof typeof DEFAULT_INTEREST_MARKUP;

/** Höchste Mahngebühr je Mahnung; Grenze der Eingabe, keine gesetzliche */
export const MAX_DUNNING_FEE: Cents = 100_000;

/** Fehler der eingegebenen Mahngebühr als Satz für das Feld, null wenn sie stimmt; leer heißt keine Gebühr */
export function dunningFeeError(text: string): string | null {
  if (text.trim() === "") return null;
  const cents = parseEuro(text);
  if (cents === null || cents < 0) return amountError("die Mahngebühr", 500, { optional: true });
  return cents > MAX_DUNNING_FEE ? `Die Mahngebühr beträgt höchstens ${formatEuro(MAX_DUNNING_FEE)}.` : null;
}

/** Längste Frist in Tagen, für die Zahlungsfrist in Mahnungen und für vorbereitete Zahlungserinnerungen (#4064) */
export const MAX_DUNNING_DAYS = 60;

/** Fehler einer eingegebenen Frist in Tagen als Satz für das Feld, null wenn sie stimmt; leer heißt Vorgabe */
export function dunningDaysError(text: string): string | null {
  const tage = text.trim();
  if (tage === "" || (/^\d+$/.test(tage) && Number(tage) >= 1 && Number(tage) <= MAX_DUNNING_DAYS)) return null;
  return `Trag 1 bis ${MAX_DUNNING_DAYS} Tage ein.`;
}

/** Eingegebener Basiszinssatz in Basispunkten: wie jedes Prozentfeld über parsePercent, aber auch negativ (§ 247 BGB) */
export function parseBaseRate(text: string): BasisPoints | null {
  return parsePercent(text, { negative: true });
}

/** Fehler des eingegebenen Basiszinssatzes als Satz für das Feld, null wenn er stimmt; leer heißt keine Verzugszinsen */
export function baseRateError(text: string): string | null {
  if (text.trim() === "") return null;
  const rate = parseBaseRate(text);
  if (rate === null) return "Trag den Basiszinssatz in Prozent ein, etwa 1,27 oder -0,88, oder lass das Feld leer.";
  if (rate < BASE_RATE_LIMITS.min || rate > BASE_RATE_LIMITS.max) {
    return `Trag einen Basiszinssatz von ${formatPercent(BASE_RATE_LIMITS.min)} bis ${formatPercent(BASE_RATE_LIMITS.max)} ein oder lass das Feld leer.`;
  }
  return null;
}

/** Verzugspauschale für Geschäftskunden (§ 288 Abs. 5 BGB) */
export const LATE_PAYMENT_FLAT_FEE: Cents = 4_000;

const dayIndex = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);

/** Verzugstage: ab dem Tag nach der Fälligkeit bis einschließlich Stichtag */
export function daysOverdue(dueDate: string, until: string): number {
  return Math.max(0, dayIndex(until) - dayIndex(dueDate));
}

/**
 * Verzugszinsen auf den offenen Betrag, taggenau, kaufmännisch gerundet. Bewusst vereinfacht mit 365 Tagen
 * je Jahr, auch im Schaltjahr (dort wären es 366); der Unterschied liegt bei rund 0,3 % der Zinsen.
 */
export function lateInterest(open: Cents, rateBasisPoints: BasisPoints, days: number): Cents {
  if (open <= 0 || rateBasisPoints <= 0 || days <= 0) return 0;
  return Math.round((open * rateBasisPoints * days) / (10_000 * 365));
}

export interface DunningAmounts {
  open: Cents;
  /** Mahngebühr, soweit sie die Pauschale übersteigt (sie wird auf die Pauschale angerechnet) */
  fee: Cents;
  flatFee: Cents;
  interest: Cents;
  interestRate: BasisPoints;
  interestDays: number;
  total: Cents;
}

export function dunningAmounts(input: {
  open: Cents;
  dueDate: string;
  date: string;
  fee: Cents;
  flatFee: boolean;
  /** Basiszinssatz plus Aufschlag; null = keine Zinsen */
  interestRate: BasisPoints | null;
  /**
   * Bei einer Ratenzahlung (#4065) die fehlenden Raten, zusammen `open`. Jede verzinst sich ab ihrem vereinbarten Termin, auch
   * wenn der Rest früher fällig gestellt ist: Davon weiß der Kunde nichts, in Verzug ist er damit nicht (§ 286 Abs. 1, Abs. 2 Nr. 1 BGB).
   */
  raten?: readonly { vereinbart: string; open: Cents }[];
}): DunningAmounts {
  const { interestRate } = input;
  const posten = input.raten?.map(({ vereinbart, open }) => ({ seit: vereinbart, open })) ?? [{ seit: input.dueDate, open: input.open }];
  const interestDays = interestRate === null ? 0 : daysOverdue(posten[0]?.seit ?? input.dueDate, input.date);
  const interest = interestRate === null ? 0 : posten.reduce((sum, p) => sum + lateInterest(p.open, interestRate, daysOverdue(p.seit, input.date)), 0);
  // Die Pauschale ist auf Kosten der Rechtsverfolgung anzurechnen (§ 288 Abs. 5 Satz 3 BGB):
  // gefordert wird höchstens der größere der beiden Beträge, nicht ihre Summe.
  const flatFee = input.flatFee ? LATE_PAYMENT_FLAT_FEE : 0;
  const fee = Math.max(0, input.fee - flatFee);
  return {
    open: input.open,
    fee,
    flatFee,
    interest,
    interestRate: input.interestRate ?? 0,
    interestDays,
    total: input.open + fee + flatFee + interest,
  };
}
