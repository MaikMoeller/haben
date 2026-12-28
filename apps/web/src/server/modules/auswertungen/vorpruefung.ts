import {
  addDays,
  addMonthsAnchored,
  dueDate,
  filingPeriodOfMonth,
  formatEuro,
  frequencyAt,
  gewinnermittlungAmTag,
  kalenderjahr,
  kontenNurBis,
  lastMonthOfPeriod,
  periodKey,
  periodLabel,
  periodRange,
  stichtag,
  stichtagMonatlich,
  unvollstaendigText,
  zeitraumZaehlt,
  type KontoAbdeckung,
  type VatPeriod,
  type Zeitraum,
} from "@haben/core";
import { formatDate } from "../../../lib/format.ts";
import { today } from "../../today.ts";
import { transitOffenAm } from "../buchhaltung/index.ts";
import { kleinunternehmerForMonth, loadCompany } from "../stammdaten/index.ts";
import {
  abgegebeneZeitraeume,
  ausstehendeFreigaben,
  computeVatFigures,
  dauerfristFor,
  ersterVoranmeldungszeitraum,
  gesendeteAbweichungen,
  kuenftigeFreigaben,
  loadFrequencies,
  preflight,
  uebernommeneJahre,
  type PreflightIssue,
  type VatFigures,
} from "../umsatzsteuer/index.ts";
import { ersterVorgang, faelligeVorlagen, kontoAbdeckung } from "../vollstaendigkeit/index.ts";
import { abgleichIssues, vatAbgleich, type Abgleich } from "./abgleich.ts";

/*
 * Vorprüfung: was in einem Zeitraum noch fehlt. Eine Abfrage für die Voranmeldung, das KI-Werkzeug und die Ansicht je Monat
 * unter Auswertungen (#4061), die auch ohne Voranmeldung geht. Nur lesend, gespeichert wird nichts.
 */

const tage = (period: VatPeriod): Zeitraum => {
  const { start, end } = periodRange(period);
  return { von: start, bis: addDays(end, -1) };
};

/** Konten, deren Umsätze vor dem Ende des Zeitraums aufhören; Gewicht und Satz wie in der BWA derselben Firma */
async function kontenZuKurz(zeitraum: Zeitraum, heute: string): Promise<PreflightIssue[]> {
  const konten = kontenNurBis(await kontoAbdeckung(), zeitraum, heute);
  if (konten.length === 0) return [];
  const ton = gewinnermittlungAmTag(await loadCompany(), zeitraum.von) === "bilanz" ? "info" : "warn";
  return [
    {
      tone: ton,
      text: unvollstaendigText({ art: "konto", ton, anzahl: konten.length, konten, link: "/bank" }, zeitraum),
      link: "/bank",
      ...(konten.length === 1 ? { konto: konten[0]!.id } : {}),
    },
  ];
}

/** Vorlagen, deren Termin im Zeitraum oder davor liegt und die der stündliche Lauf nicht anlegen konnte */
async function faelligeVorlagenHinweise(zeitraum: Zeitraum, heute: string): Promise<PreflightIssue[]> {
  const { rechnungen, belege } = await faelligeVorlagen(zeitraum.bis < heute ? zeitraum.bis : heute);
  const hinweis = (n: number, eine: string, mehrere: string, link: PreflightIssue["link"]): PreflightIssue[] =>
    n > 0 ? [{ tone: "warn", text: `${n} ${n === 1 ? `${eine} ist` : `${mehrere} sind`} fällig und noch nicht angelegt.`, link }] : [];
  return [
    ...hinweis(rechnungen, "wiederkehrende Rechnung", "wiederkehrende Rechnungen", "/rechnungen/wiederkehrend"),
    ...hinweis(belege, "Dauerbeleg", "Dauerbelege", "/dauerbelege"),
  ];
}

interface Angaben {
  /** Wenn der Aufrufer ihn schon hat */
  abgleich?: Abgleich | undefined;
  heute?: string;
  /** false: Zum Zeitraum gehört keine Voranmeldung, die Sätze sprechen dann nicht davon */
  meldung?: boolean;
}

/** Alle Hinweise der Vorprüfung */
export async function vorpruefung(
  period: VatPeriod,
  figures: VatFigures,
  { abgleich, heute = today(), meldung = true }: Angaben = {},
): Promise<PreflightIssue[]> {
  const zeitraum = tage(period);
  return [
    ...(await kontenZuKurz(zeitraum, heute)),
    ...(await faelligeVorlagenHinweise(zeitraum, heute)),
    ...(await preflight(period, figures, meldung)),
    ...abgleichIssues(abgleich ?? (await vatAbgleich(period)), meldung),
  ];
}

/**
 * Umbuchungen vom Zwischenkonto, die ausstehen oder noch kommen, ohne zu buchen: für die Monatsansicht und das KI-Werkzeug.
 * Die Voranmeldung holt sie beim Öffnen nach (freigabenVorDerVoranmeldung). Zurück reicht der Lauf nur bis ins Vorjahr.
 */
export async function freigabenHinweise(period: VatPeriod, heute: string, meldung = true): Promise<PreflightIssue[]> {
  const { start, end } = periodRange(period);
  const ausstehend = period.year >= kalenderjahr(heute) - 1 ? await ausstehendeFreigaben(heute, meldung) : [];
  return [...ausstehend, ...(await kuenftigeFreigaben(start, end, heute))];
}

export interface MonatsVorpruefung {
  monat: VatPeriod;
  zeitraum: Zeitraum;
  /** `leer`: In Haben gibt es bis zum Ende des Monats noch nichts und nichts zu tun, etwa vor dem Start */
  stand: "kuenftig" | "laeuft" | "vorbei" | "leer";
  hinweise: PreflightIssue[];
  /** Mindestens ein Konto hat Umsätze bis zum Ende des Monats, bei einem laufenden bis gestern */
  bankAktuell: boolean;
  /** Die Voranmeldung, zu der der Monat gehört; null, wenn keine abzugeben ist */
  voranmeldung: {
    key: string;
    bezeichnung: string;
    faellig: string;
    stand: "abgegeben" | "ueberfaellig" | "offen" | "laeuft";
    /** Kennzahlen, die seit der Abgabe nicht mehr zu den Buchungen passen */
    geaendert: string[];
  } | null;
}

async function voranmeldungDesMonats(monat: VatPeriod, heute: string): Promise<MonatsVorpruefung["voranmeldung"]> {
  const settings = await loadFrequencies();
  const zeitraum = filingPeriodOfMonth(monat, frequencyAt(settings, monat));
  if (!zeitraum) return null;
  const ende = lastMonthOfPeriod(zeitraum);
  if (!zeitraumZaehlt(settings, await ersterVoranmeldungszeitraum(heute), zeitraum, await kleinunternehmerForMonth(ende.year, ende.month))) return null;
  const key = periodKey(zeitraum);
  const abgegeben = (await abgegebeneZeitraeume()).some((z) => periodKey(z) === key);
  const { bundesland } = await loadCompany();
  const faellig = dueDate(zeitraum, bundesland, await dauerfristFor(zeitraum.year));
  const offen = faellig < heute ? "ueberfaellig" : "offen";
  return {
    key,
    bezeichnung: periodLabel(zeitraum),
    faellig,
    stand: abgegeben ? "abgegeben" : tage(zeitraum).bis < heute ? offen : "laeuft",
    // Beim Update auf das Journal übernommene Abweichungen sind entschieden (#1200)
    geaendert: abgegeben && !(await uebernommeneJahre()).has(zeitraum.year) ? await geaenderteKennzahlen(zeitraum) : [],
  };
}

const geaenderteKennzahlen = async (zeitraum: VatPeriod) => (await gesendeteAbweichungen([zeitraum.year], undefined, zeitraum)).map((a) => a.feld);

/** Konten, die `kontenNurBis` auslässt: ohne jeden Umsatz oder seit mehr als drei Monaten ohne neue */
function kontenOhneStand(konten: readonly KontoAbdeckung[], zeitraum: Zeitraum, tag: string | null, tagMonatlich: string | null): PreflightIssue[] {
  const seit = addMonthsAnchored(zeitraum.von, -3, 1);
  return konten.flatMap((k): PreflightIssue[] => {
    const bisSpaetestens = k.monatlich ? tagMonatlich : tag;
    if (!bisSpaetestens) return [];
    if (k.bis === null) return [{ tone: "info", text: `Zum Konto „${k.name}“ gibt es noch keine Umsätze.`, link: "/bank", konto: k.id, kenntnis: true }];
    if (k.bis >= seit || k.bis >= bisSpaetestens) return [];
    return [
      {
        tone: "info",
        text: `Vom Konto „${k.name}“ gibt es nur Umsätze bis ${formatDate(k.bis)}. Kommen keine mehr, leg es unter Einstellungen › Bank still.`,
        link: "/bank",
        konto: k.id,
      },
    ];
  });
}

async function geldtransitHinweis(bis: string): Promise<PreflightIssue[]> {
  const offen = await transitOffenAm(bis);
  if (!offen) return [];
  return [
    {
      tone: "info",
      text: `Im Geldtransit standen am Monatsende ${formatEuro(Math.abs(offen.saldo))}. Ist ein Übertrag zwischen deinen Konten noch unterwegs, ist nichts zu tun, sonst fehlt die Gegenbuchung.`,
      link: "/konten",
      sachkonto: offen.konto,
      kenntnis: true,
    },
  ];
}

/** Die Vorprüfung eines Monats, auch für Quartalszahler, Befreite und Kleinunternehmer (#4061) */
export async function monatsVorpruefung(monat: VatPeriod, heute = today()): Promise<MonatsVorpruefung> {
  const zeitraum = tage(monat);
  if (zeitraum.von > heute) return { monat, zeitraum, stand: "kuenftig", hinweise: [], bankAktuell: false, voranmeldung: null };
  const voranmeldung = await voranmeldungDesMonats(monat, heute);
  const meldung = voranmeldung !== null;
  const konten = await kontoAbdeckung();
  const tag = stichtag(zeitraum, heute);
  const tagMonatlich = stichtagMonatlich(zeitraum, heute);
  const hinweise = [
    ...(await freigabenHinweise(monat, heute, meldung)),
    ...(await vorpruefung(monat, await computeVatFigures(monat), { heute, meldung })),
    ...kontenOhneStand(konten, zeitraum, tag, tagMonatlich),
    ...(await geldtransitHinweis(zeitraum.bis)),
  ];
  const beginn = await ersterVorgang();
  const leer = !meldung && (!beginn || beginn > zeitraum.bis) && hinweise.every((h) => h.kenntnis);
  return {
    monat,
    zeitraum,
    stand: leer ? "leer" : zeitraum.bis >= heute ? "laeuft" : "vorbei",
    hinweise: leer ? [] : hinweise,
    bankAktuell: konten.some((k) => {
      const bis = k.monatlich ? tagMonatlich : tag;
      return bis !== null && k.bis !== null && k.bis >= bis;
    }),
    voranmeldung,
  };
}
