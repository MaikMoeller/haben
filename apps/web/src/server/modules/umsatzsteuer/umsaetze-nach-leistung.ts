import {
  isQuarter,
  kleinunternehmerAm,
  lastMonthOfPeriod,
  periodRange,
  quarterOfMonth,
  type Cents,
  type JournalKennzahlen,
  type VatPeriod,
  type Versteuerung,
  kalenderjahr,
} from "@haben/core";
import type { Db, Tx } from "../../db/index.ts";
import { leistungstagDerKette, nachLeistungBisZurRueckzahlung } from "../rechnungen/index.ts";
import { kleinunternehmerStand, lastDayOfMonth } from "../stammdaten/index.ts";
import { entnahmeQuellenImJahr } from "./entnahme-quellen.ts";
import { ausbuchungenNachLeistung, gehalteneMinderungen, rechnungenNachLeistung, type Rechnung, summe, type Taxes, type Zaehlt } from "./leistung-belege.ts";
import { steuerfreieNachLeistung, steuerfreieZurueckgenommen, steuerfreiNachLeistung } from "./steuerfrei-nach-leistung.ts";
import type { RevenueSource } from "./vat-figures.ts";
import { kennzahlenAusDemJournal, steuerJeKost1ImJahr } from "./vat-journal.ts";

/*
 * Steuerfreie Umsätze im Zeitraum der Leistung, auch bei Ist-Versteuerung: Kz 48 (§ 4 Nr. 8 bis 29 und § 19 Abs. 1 UStG)
 * und Kz 43 (Ausfuhr). Die Anleitung zur UStVA 2026 sagt unter beiden Kennzahlen: „Anzahlungen zu steuerfreien Umsätzen
 * tragen Sie bitte nicht ein. Den Gesamtbetrag (Anzahlungen und Restzahlung) geben Sie bitte im Voranmeldungszeitraum der
 * Leistungsausführung an.“ Eine Ausnahme für die Ist-Versteuerung nennt sie nicht
 * (https://www.elster.de/eportal/helpGlobal?themaGlobal=help_ustva_2026#kz48 und #kz43). Rechnungen zählen nach dem
 * Leistungstag; Anzahlungen nicht, die Schlussrechnung mit den abgezogenen Anzahlungen. Die Anleitung verlangt unter
 * „Allgemein“, Entgeltminderungen bei den Bemessungsgrundlagen zu berücksichtigen (§ 17 UStG): Storno und Korrektur zählen
 * im Monat ihres Datums, schon bezahltes Entgelt mindern sie aber erst mit der Rückzahlung, wie in Kz 81 und 86 (#1228,
 * UStAE 17.1 Abs. 2 Satz 3; rechnungen/rueckzahlung-nach-leistung.ts); Skonto und Forderungsausfall buchen nur Unbezahltes
 * aus und zählen im Monat der Ausbuchung bzw. ihrer Aufhebung. Bareinnahmen und direkt gebuchte Erlöse ohne Rechnung zählen
 * am Tag der Zahlung: Ohne Rechnung kennt Haben keinen anderen Tag (bareinnahme.ts, direkt-kategorie.ts in @haben/core).
 *
 * Umsätze als Kleinunternehmer (#1268): Das Journal trägt sie mit dem Steuerschlüssel „KU“, der in keine Kennzahl führt;
 * die Summe kommt bei Ist und Soll aus Rechnungen, Bareinnahmen, Direktbuchungen und entnommenen Anlagen (#1970). Erst ab
 * 2025: Vorher war ein Umsatz nach § 19 Abs. 1 nicht steuerfrei, Kz 48 der UStVA 2024 nennt nur § 4 Nr. 8 bis 29, die der
 * UStVA 2025 auch § 19 Abs. 1 (ERiC 44.3.6.0, UStVA-2024.xsd und UStVA-2025.xsd, Element Kz48). Storno, Korrektur und Ausbuchung eines Umsatzes von
 * 2024 mindern Kz 48 deshalb auch 2025 nicht. Ebenso nach dem Wechsel zur Regelbesteuerung (#2014, Entscheidung in #2851):
 * Für die Zeit als Kleinunternehmer gab es keine Voranmeldung, Minderungen einer Leistung von damals zählen nach ihrem
 * Zeitraum und bleiben aus Kz 48 eines regelbesteuerten Zeitraums (Abschn. 19.7 Abs. 3 UStAE).
 *
 * § 4 UStG und Ausfuhr (#1312): steuerfrei-nach-leistung.ts, dort auch der Übergang (nur Rechnungen mit Kennzeichen).
 */

const STEUERFREI_AB = "2025-01-01";

/**
 * Kleinunternehmer: Entscheidend ist der Anfang der Kette. Anzahlungen zählen nicht, auch nicht ihr Storno, ihre Korrektur
 * und deren Storno, das auf die Korrektur verweist (cancelInvoice), und Leistungen vor 2025 nicht. Eine Minderung (Storno,
 * Korrektur, Ausbuchung) in einem regelbesteuerten Zeitraum zählt nicht, wenn der Zeitraum der Leistung ohne Voranmeldung
 * blieb (`ohneVoranmeldung`: am Ende als Kleinunternehmer). Stand die Leistung in einer, etwa im Monat des Wechsels, mindert
 * sie Kz 48 wie sonst (Review #2851).
 */
function kleinunternehmerZaehlt(
  abWechseltag: (tag: string) => boolean,
  regelbesteuert: boolean,
  ohneVoranmeldung: (leistungstag: string) => boolean,
): { rechnung: Zaehlt; minderung: Zaehlt } {
  const anfangZaehlt = async (r: Rechnung, taxes: Taxes, minderung: boolean) => {
    const anfang = await taxes.original(r);
    const tag = leistungstagDerKette(anfang);
    // Nach dem rückwirkenden Wechsel (#2842) war die Leistung ab dem Wechseltag nie nach § 19 Abs. 1 UStG
    // steuerfrei. Rechnung und Storno bleiben dann auch in verschiedenen Monaten aus Kz 48 (Anleitung oben).
    if (anfang.advanceType === "anzahlung" || tag < STEUERFREI_AB || abWechseltag(tag)) return false;
    return !(minderung && regelbesteuert && ohneVoranmeldung(tag));
  };
  return {
    rechnung: (r, taxes) => anfangZaehlt(r, taxes, r.kind !== "rechnung"),
    minderung: (r, taxes) => anfangZaehlt(r, taxes, true),
  };
}

/** Die Regel aus kleinunternehmerZaehlt für einen Zeitraum */
async function zaehltAlsKleinunternehmer(period: VatPeriod, q: Db | Tx) {
  // Stand am Ende des Zeitraums, wie die Voranmeldung ihn liest (vat-figures.ts)
  const stand = await kleinunternehmerStand(q);
  const am = (tag: string) => kleinunternehmerAm(stand, tag);
  // Nur ein ausdrücklich eingetragener Tag ändert den bisherigen Stand rückwirkend.
  // Bei einem nach hinten berichtigten Wechsel gilt davor wieder der Kleinunternehmer.
  const abWechseltag = (tag: string) => !am(tag) && stand.aenderungen.findLast((a) => a.date <= tag)?.ab === true;
  const { year, month } = lastMonthOfPeriod(period);
  // Der Zeitraum der Leistung in derselben Länge (Monat oder Quartal), mit seinem Stand am Ende
  const ende = (date: string) => {
    const monat = { year: kalenderjahr(date), month: Number(date.slice(5, 7)) };
    const letzter = lastMonthOfPeriod(isQuarter(period) ? { ...monat, month: quarterOfMonth(monat.month) } : monat);
    return lastDayOfMonth(letzter.year, letzter.month);
  };
  return kleinunternehmerZaehlt(abWechseltag, !am(lastDayOfMonth(year, month)), (leistungstag) => am(ende(leistungstag)));
}

/** Die Umsätze als Kleinunternehmer im Zeitraum: Rechnungen, Ausbuchungen, gehaltene Minderungen, Bareinnahmen und Direktbuchungen */
async function kleinunternehmerUmsaetze(period: VatPeriod, revenue: readonly RevenueSource[], q: Db | Tx): Promise<RevenueSource[]> {
  if (periodRange(period).start < STEUERFREI_AB) return [];
  // Ohne Rechnung, dazu entnommene Anlagen, die beim Kauf zum Vorsteuerabzug berechtigt haben (#1970)
  const ohneRechnung = revenue.filter((r) => (r.type === "kasse" || r.type === "direkt" || r.type === "entnahme") && r.treatment === "kleinunternehmer");
  const zaehlt = await zaehltAlsKleinunternehmer(period, q);
  return [
    ...ohneRechnung,
    ...(await rechnungenNachLeistung(period, ["kleinunternehmer"], zaehlt.rechnung, q)),
    ...(await ausbuchungenNachLeistung(period, ["kleinunternehmer"], zaehlt.minderung, q)),
    ...(await gehalteneMinderungen(period, ["kleinunternehmer"], zaehlt.minderung, (r, taxes) => nachLeistungBisZurRueckzahlung(r, q, taxes), q)),
  ];
}

/** Neue Buchungen, die Kz 43 und 48 neben dem Journal ändern: Rechnungen, Rechnungen mit neuer Ausbuchung, Direktbuchungen als Kleinunternehmer */
export interface NeuNachLeistung {
  rechnungen: ReadonlySet<string>;
  ausgebucht: ReadonlySet<string>;
  /** Als Kleinunternehmer direkt gebucht, mit dem Tag der Zahlung */
  direkt: readonly { tag: string; betrag: Cents }[];
}

/** Was in dieser Transaktion zurückgenommene Übernahmen (#3969) bisher zu Kz 43 und 48 beitrugen; `rechnungenNachLeistung` lässt sie schon aus */
async function zurueckgenommen(period: VatPeriod, q: Db | Tx): Promise<Cents> {
  const kleinunternehmer =
    periodRange(period).start < STEUERFREI_AB
      ? []
      : await rechnungenNachLeistung(period, ["kleinunternehmer"], (await zaehltAlsKleinunternehmer(period, q)).rechnung, q, "jetzt zurückgenommen");
  return summe([...(await steuerfreieZurueckgenommen(period, q)), ...kleinunternehmer]);
}

/** Was `neu` nach dem Leistungstag zu Kz 43 und 48 des Zeitraums beiträgt, neben dem Journal (voranmeldung-frage.ts) */
export async function nachLeistungstag(period: VatPeriod, { rechnungen, ausgebucht, direkt }: NeuNachLeistung, q: Db | Tx): Promise<Cents> {
  const { start, end } = periodRange(period);
  const einnahmen = start < STEUERFREI_AB ? [] : direkt.filter(({ tag }) => tag >= start && tag < end);
  const quellen =
    rechnungen.size + ausgebucht.size === 0 ? [] : [...(await steuerfreieNachLeistung(period, q)), ...(await kleinunternehmerUmsaetze(period, [], q))];
  const neu = quellen.filter((r) => (r.type === "ausbuchung" ? ausgebucht : rechnungen).has(r.invoiceId));
  const weg = rechnungen.size === 0 ? 0 : await zurueckgenommen(period, q);
  return summe(neu) - weg + einnahmen.reduce((s, { betrag }) => s + betrag, 0);
}

/** Entnahmen in Kz 81: Die Kennzahl gehört zur Behandlung „regulaer“ (Zuordnung je Behandlung wie in der Voranmeldung, #2557) */
const regelbesteuerteEntnahmen = (revenue: readonly RevenueSource[]) => revenue.filter((r) => r.type === "entnahme" && r.treatment === "regulaer");

const steuerSumme = (revenue: readonly RevenueSource[]): Cents => revenue.reduce((s, r) => s + r.tax, 0);

/**
 * Die Kennzahlen der Voranmeldung: aus dem Journal (#542, #1116), wie bei DATEV aus Konto und Steuerschlüssel; dazu die
 * Privatnutzung von Fahrzeugen und entnommene Anlagen je Monat aus dem Anlagenverzeichnis (das Journal bucht sie erst mit
 * der AfA, entnahme-quellen.ts), die Umsätze
 * als Kleinunternehmer in Kz 48, die das Journal ohne Kennzahl trägt (#1268), und Kz 43 und 48 für § 4 und Ausfuhr im
 * Zeitraum der Leistung, ohne Anzahlungen (#1312). `revenue` sind die Quellen unter den Kennzahlen, passend dazu.
 */
export async function kennzahlenDerVoranmeldung(
  period: VatPeriod,
  versteuerung: Versteuerung,
  revenue: readonly RevenueSource[],
  q: Db | Tx,
): Promise<
  JournalKennzahlen & {
    kz48Kleinunternehmer: Cents;
    kleinunternehmerUmsaetze: RevenueSource[];
    revenue: RevenueSource[];
  }
> {
  const { kennzahlen, nullsatzOhneKennzahl, ...journal } = await kennzahlenAusDemJournal(period, versteuerung, q);
  const entnahme = regelbesteuerteEntnahmen(revenue);
  kennzahlen.kz81 += summe(entnahme);
  kennzahlen.tax81 += steuerSumme(entnahme);
  const steuerfrei = await steuerfreiNachLeistung(period, versteuerung, journal, revenue, q);
  const kleinunternehmer = await kleinunternehmerUmsaetze(period, revenue, q);
  const kz48Kleinunternehmer = summe(kleinunternehmer);
  return {
    ...kennzahlen,
    kz43: kennzahlen.kz43 + steuerfrei.kz43,
    kz48: kennzahlen.kz48 + steuerfrei.kz48 + kz48Kleinunternehmer,
    kz48Kleinunternehmer,
    kleinunternehmerUmsaetze: kleinunternehmer,
    // 0 % übernommener oder vor #3407 gebuchter Rechnungen steht im Journal ohne Kennzahl, nicht in Kz 87
    revenue: steuerfrei.revenue.map((r) =>
      r.rate === 0 && r.treatment === "regulaer" && nullsatzOhneKennzahl.has(r.invoiceId) ? { ...r, ohneKennzahl: true } : r,
    ),
  };
}

/**
 * Die Zahllast wie gebucht je KOST1 für die Zeiträume eines Jahres (#3925), `null` ohne KOST1: dieselbe Steuer wie in
 * `kennzahlenDerVoranmeldung`, ohne die übrigen Kennzahlen. Liest Journal und Entnahmen des Jahres einmal und verteilt sie danach auf
 * den gefragten Zeitraum. Die Entnahmen, der einzige Teil der Steuer außerhalb des Journals, tragen keine KOST1.
 */
export async function zahllastJeKost1ImJahr(year: number, versteuerung: Versteuerung, q: Db | Tx): Promise<(period: VatPeriod) => Map<string | null, Cents>> {
  const steuer = await steuerJeKost1ImJahr(year, versteuerung, q);
  const entnahmen = await entnahmeQuellenImJahr(year, q);
  return (period) => {
    const jeKost1 = steuer(period);
    return jeKost1.set(null, (jeKost1.get(null) ?? 0) + steuerSumme(regelbesteuerteEntnahmen(entnahmen(period))));
  };
}
