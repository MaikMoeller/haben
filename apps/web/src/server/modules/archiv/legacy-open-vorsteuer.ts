import { kleinunternehmerBeimBezug, positionenOhneVorsteuerabzug, VOLLER_ABZUG } from "@haben/core";
import type { schema, Tx } from "../../db/index.ts";
import { betriebeDerPositionen, wirksameVorsteuer, type Belegposition } from "../belege/index.ts";
import { kleinunternehmerStand } from "../stammdaten/index.ts";
import type { openBooks } from "../buchhaltung/index.ts";
import { belegterLeistungszeitraum } from "./legacy-leistung.ts";
import { einfuhrAlsSonstiges } from "./legacy-open-positionen.ts";

/* Vorsteuer eines übernommenen Ausgabebelegs (legacy-open-uebernahme.ts): was Haben abzieht und was das Altprogramm gemeldet hat. */

type LegacyVoucher = typeof schema.lexofficeVouchers.$inferSelect;
type Amount = { taxRate: number; net: number; tax: number };

export type VorsteuerMeldung = "angemeldet" | "nachtragen" | "berichtigen" | "keine";

type Vorsteuer = ReturnType<typeof vorsteuerJePosition>;

const istEinfuhr = (p: Belegposition) => p.category === "einfuhrumsatzsteuer";

/** Abziehbare Steuer: ein Satz mit ausgewiesener Steuer oder Einfuhrumsatzsteuer. Sonst gibt es nichts nachzutragen oder zu berichtigen */
const ausgewiesen = (vorsteuer: Vorsteuer) =>
  vorsteuer.wirksameBetraege.some((a) => a.vorsteuerAnteil !== 0 && a.tax !== 0) || [...vorsteuer.anteile].some(([p, anteil]) => istEinfuhr(p) && anteil !== 0);

/**
 * Was das Altprogramm von der Vorsteuer gemeldet hat, verglichen mit dem, was Haben abzieht: Das Altprogramm nahm den
 * Kleinunternehmer-Stand am Belegdatum, Haben den am Tag der Leistung (#3124). Liegt dazwischen der Wechsel zur
 * Regelbesteuerung, fehlt die Vorsteuer dort; abziehbar ist sie, sobald Leistung und Rechnung vorliegen, bei Zahlung nach dem
 * Wechsel, aber vor der Leistung, im Monat der Zahlung (Abschn. 15.1 Abs. 5 Satz 1 Nr. 1, 15.2 Abs. 2 Satz 6, 15.3 Abs. 1 Satz 2
 * UStAE); für eine Zahlung vor dem Wechsel gilt nur § 15a UStG (Abschn. 15.3 Abs. 2 UStAE). Ebenso beim Wechsel zum
 * Kleinunternehmer mit der Leistung davor und der Rechnung danach. War die Firma am Belegdatum regelbesteuert und am Tag der
 * Leistung Kleinunternehmer, in welcher Richtung auch immer, ist sie dort angemeldet, aber nicht abziehbar (`vorsteuerDerUebernahme`).
 */
function vorsteuerMeldung(amBelegdatum: Vorsteuer, amLeistungstag: Vorsteuer): VorsteuerMeldung {
  if (amLeistungstag.vorsteuerAbzug) {
    if (amBelegdatum.vorsteuerAbzug) return "angemeldet";
    return ausgewiesen(amLeistungstag) ? "nachtragen" : "keine";
  }
  return ausgewiesen(amBelegdatum) ? "berichtigen" : "keine";
}

/**
 * Wie wirksameVorsteuer, aber Geschenke ohne Abzug (§ 15 Abs. 1a UStG) verlieren nur ihre eigene Vorsteuer: Ein Entwurf mit
 * anderen Positionen im selben Satz lässt sich nicht buchen (vorsteuerabzugProblem) und wird geteilt, ein alter Beleg steht fest.
 * Ein Satz mit und ohne Abzug hat null, seinen Abzug tragen die Positionen (gemischterAbzug); null dann auch am Beleg.
 */
function vorsteuerJePosition(
  firma: Parameters<typeof wirksameVorsteuer>[0],
  amounts: readonly Amount[],
  positionen: readonly Belegposition[],
  betriebe: Awaited<ReturnType<typeof betriebeDerPositionen>>,
) {
  const ohneAbzug = positionenOhneVorsteuerabzug(positionen);
  const uebrige = positionen.filter((p) => !ohneAbzug.has(p));
  // Zu 0 % gibt es keine Vorsteuer zu verlieren
  const gemischt = new Set(uebrige.flatMap((p) => (p.taxRate !== 0 && [...ohneAbzug].some((o) => o.taxRate === p.taxRate) ? [p.taxRate] : [])));
  const alle = wirksameVorsteuer(firma, { vorsteuerAnteil: null }, amounts, positionen, betriebe);
  if (gemischt.size === 0) return alle;
  const { anteile: ohneGeschenke } = wirksameVorsteuer(firma, { vorsteuerAnteil: null }, amounts, uebrige, betriebe);
  const anteile = new Map(
    positionen.flatMap((p) => {
      const anteil = gemischt.has(p.taxRate) && !ohneAbzug.has(p) ? ohneGeschenke.get(p) : alle.anteile.get(p);
      return anteil === undefined ? [] : [[p, anteil] as const];
    }),
  );
  const wirksameBetraege = alle.wirksameBetraege.map((a) => {
    const werte = new Set([...anteile].flatMap(([p, anteil]) => (p.taxRate === a.taxRate ? [anteil] : [])));
    return gemischt.has(a.taxRate) && werte.size > 1 ? { ...a, vorsteuerAnteil: null } : a;
  });
  return {
    vorsteuerAnteil: wirksameBetraege.some((a) => a.vorsteuerAnteil === null) ? null : alle.vorsteuerAnteil,
    wirksameBetraege,
    anteile,
    vorsteuerAbzug: wirksameBetraege.some((a) => a.vorsteuerAnteil === null || a.vorsteuerAnteil > 0),
  };
}

/**
 * Abziehbarer Anteil wie beim Buchen (wirksameVorsteuer): Kleinunternehmer (§ 19 Abs. 1 Satz 1 mit § 15 Abs. 2 Satz 1 Nr. 1
 * UStG) und „ohne Vorsteuerabzug“ ziehen nichts ab (#3113), nicht abziehbare Geschenke nie (§ 15 Abs. 1a UStG, #2474). Sonst
 * zählte die Zahlung die Steuer als gezahlte Vorsteuer statt brutto in der Kategorie bzw. in der Spalte „nicht abziehbar“.
 * Kleinunternehmer nach dem Stand am Tag der Leistung, nicht beim Übernehmen (kleinunternehmerBeimBezug, #3124); „ohne
 * Vorsteuerabzug“ hat keinen Verlauf und gilt wie heute. Einfuhrumsatzsteuer ohne Abzug gehört zu den Kosten (§ 9b Abs. 1 EStG):
 * In `positionen` steht sie dann als „Sonstiges“, denn ihre Kategorie zählt immer als gezahlte Vorsteuer (#4621).
 */
export async function vorsteuerDerUebernahme(
  tx: Tx,
  company: Awaited<ReturnType<typeof openBooks>>,
  voucher: LegacyVoucher,
  amounts: readonly Amount[],
  positionen: readonly Belegposition[],
) {
  const { serviceFrom, serviceTo } = belegterLeistungszeitraum(voucher);
  const stand = await kleinunternehmerStand(tx);
  // Übernommene Belege haben keine KOST1: Bei eingeschalteten Betrieben gehören sie zum Rückfall-Betrieb wie jede Zeile ohne KOST1
  const betriebe = await betriebeDerPositionen(tx, positionen, company);
  const vorsteuerBei = (kleinunternehmer: boolean) => vorsteuerJePosition({ ...company, kleinunternehmer }, amounts, positionen, betriebe);
  const vorsteuer = vorsteuerBei(kleinunternehmerBeimBezug(stand, { belegdatum: voucher.date, leistungVon: serviceFrom, leistungBis: serviceTo }));
  // Auch am Belegdatum gilt der Wechsel zum Kleinunternehmer ab dem 1. Januar, sonst verlangte die Notiz bei gleichem Tag eine Berichtigung
  const amBelegdatum = vorsteuerBei(kleinunternehmerBeimBezug(stand, { belegdatum: voucher.date }));
  const meldung = vorsteuerMeldung(amBelegdatum, vorsteuer);
  if (!positionen.some((p) => istEinfuhr(p) && vorsteuer.anteile.get(p) !== VOLLER_ABZUG)) return { ...vorsteuer, meldung, positionen };
  // Alle Positionen gehören zum selben Betrieb: Zieht die Einfuhrumsatzsteuer nichts ab, zieht keine etwas ab
  const ohneEinfuhr = einfuhrAlsSonstiges(positionen);
  return { ...vorsteuer, meldung, positionen: ohneEinfuhr, anteile: new Map(ohneEinfuhr.map((p) => [p, 0] as const)) };
}
