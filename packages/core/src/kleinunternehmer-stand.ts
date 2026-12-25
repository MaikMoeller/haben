import { leistungsdatum, type Leistungsangabe } from "./leistungsdatum.ts";

/*
 * Kleinunternehmer (§ 19 UStG) an einem Tag, aus den gespeicherten Wechseln. Als Daten, damit Server
 * und Formulare denselben Stand lesen: Der Server prüft eine Bareinnahme gegen den Stand am Ende ihres Monats
 * (kleinunternehmerForMonth), das Formular bietet dafür die passende Steuerbehandlung an (#276).
 *
 * Ein Wechsel zählt ab dem Tag der Umstellung, es sei denn, er nennt den Tag, ab dem er gilt („Regelbesteuerung ab“,
 * #2772). Ein solcher Eintrag sagt zugleich, dass bis zum Vortag der andere Stand galt.
 */

export interface KleinunternehmerAenderung {
  /** JJJJ-MM-TT, deutsche Zeit: Tag der Umstellung oder, mit `ab`, der angegebene Tag */
  date: string;
  value: boolean;
  /** Der Tag ist angegeben, nicht der Zeitpunkt der Umstellung: bis zum Vortag galt `!value` */
  ab?: boolean;
}

export interface KleinunternehmerStand {
  /** Änderungen in der Reihenfolge des Speicherns */
  aenderungen: KleinunternehmerAenderung[];
  /** Stand der Firmendaten heute; gilt, wenn noch kein Wechsel gespeichert ist */
  aktuell: boolean;
}

/** Ein Abschnitt gleichen Stands ab `von` (null: ohne Anfang) bis zum Beginn des nächsten */
export interface KleinunternehmerAbschnitt {
  von: string | null;
  value: boolean;
}

export function vortag(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

function standIn(abschnitte: readonly KleinunternehmerAbschnitt[], date: string): KleinunternehmerAbschnitt {
  return abschnitte.findLast((a) => a.von === null || a.von <= date) ?? abschnitte[0]!;
}

/** Ab `von` gilt `value`; was vorher galt, bleibt */
function ab(abschnitte: readonly KleinunternehmerAbschnitt[], von: string | null, value: boolean): KleinunternehmerAbschnitt[] {
  const davor = von === null ? [] : abschnitte.filter((a) => a.von === null || a.von < von);
  return [...davor, { von, value }].filter((a, i, alle) => i === 0 || a.value !== alle[i - 1]!.value);
}

/**
 * Der Stand als Abschnitte. Jede Änderung gilt ab ihrem Tag; vor der ersten gilt ihr Wert (Anlegen der Firmendaten),
 * bei einer mit angegebenem Tag der andere. Eine mit angegebenem Tag setzt außerdem den Abschnitt, der vor ihr mit
 * demselben Stand begann, auf den anderen: So verschiebt eine Berichtigung den Wechsel nach vorn wie nach hinten.
 */
export function kleinunternehmerVerlauf(stand: KleinunternehmerStand): KleinunternehmerAbschnitt[] {
  const abschnitte = stand.aenderungen.reduce<KleinunternehmerAbschnitt[]>(mitAenderung, []);
  return abschnitte.length > 0 ? abschnitte : [{ von: null, value: stand.aktuell }];
}

/** Die Abschnitte nach einer weiteren Änderung */
function mitAenderung(abschnitte: KleinunternehmerAbschnitt[], { date, value, ab: angegeben }: KleinunternehmerAenderung): KleinunternehmerAbschnitt[] {
  if (abschnitte.length === 0) return angegeben ? ab([{ von: null, value: !value }], date, value) : [{ von: null, value }];
  const vorher = angegeben ? standIn(abschnitte, vortag(date)) : undefined;
  const berichtigt = vorher && vorher.value === value ? ab(abschnitte, vorher.von, !value) : abschnitte;
  return ab(berichtigt, date, value);
}

/** Ob der Status in einem Zeitraum durchgehend, zeitweise oder gar nicht gilt */
export type KleinunternehmerImZeitraum = "ganz" | "teils" | "nein";

/** Eingeschaltet gilt der Status ab dem 1. Januar, auch wenn er später gespeichert ist (kleinunternehmerFuerLeistungstag) */
export function kleinunternehmerImZeitraum(stand: KleinunternehmerStand, { von, bis }: { von: string; bis: string }): KleinunternehmerImZeitraum {
  const abschnitte = kleinunternehmerVerlauf(stand).reduce<KleinunternehmerAbschnitt[]>(
    (davor, a) => ab(davor, a.von && a.value ? `${a.von.slice(0, 4)}-01-01` : a.von, a.value),
    [],
  );
  if (abschnitte.some((a) => a.von !== null && a.von > von && a.von <= bis)) return "teils";
  return standIn(abschnitte, von).value ? "ganz" : "nein";
}

/** Status am Ende des Tages */
export function kleinunternehmerAm(stand: KleinunternehmerStand, date: string): boolean {
  return standIn(kleinunternehmerVerlauf(stand), date).value;
}

/**
 * Ist `year` das Jahr des Wechsels vom Kleinunternehmer zur Regelbesteuerung (#4093)? Es zählt der Tag des Wechsels, nicht der
 * Stand am Ende des Vorjahres: Wer erst im Januar Kleinunternehmer wird, kann die Grenze im selben Jahr überschreiten.
 */
export function wechseltZurRegelbesteuerung(stand: KleinunternehmerStand, year: number): boolean {
  const gewechselt = kleinunternehmerVerlauf(stand).some((a) => !a.value && a.von !== null && Number(a.von.slice(0, 4)) === year);
  return gewechselt && !kleinunternehmerAm(stand, `${year}-12-31`);
}

/**
 * Fällt eine Leistung vom `leistungstag` unter § 19 UStG? Es zählt der Stand am Ende ihres Kalenderjahres:
 *
 * - Umsätze vor dem Übergang zur Regelbesteuerung bleiben nach § 19 (Abschn. 19.7 Abs. 1 Satz 1 UStAE, #2014), aber nur
 *   bei einem Wechsel zum Jahresbeginn. Mitten im Jahr unterliegt auch ein vorher ausgeführter, danach vereinnahmter Umsatz
 *   der Regelbesteuerung (Abschn. 19.7 Abs. 1 Satz 2 und 3 UStAE); das bildet Haben nicht ab, § 19 bleibt dann für das
 *   ganze Jahr gesperrt (Entscheidung in #2851).
 * - Umsätze vor dem Übergang zu § 19 unterliegen der Regelbesteuerung (Abschn. 19.7 Abs. 5 Satz 1 UStAE, #2938). Der
 *   Übergang gilt ab dem 1. Januar, auch wenn er später gespeichert ist: § 19 Abs. 1 Satz 1 UStG fragt nach dem Umsatz je
 *   Kalenderjahr, und das Einschalten geht nur, solange im Jahr nichts gebucht ist (stammdaten/kleinunternehmer-verlauf.ts).
 */
export function kleinunternehmerFuerLeistungstag(stand: KleinunternehmerStand, leistungstag: string): boolean {
  return kleinunternehmerAm(stand, `${leistungstag.slice(0, 4)}-12-31`);
}

/**
 * Unterliegt die Zahlung im Jahr `zahlungsjahr` auf eine Rechnung der Regelbesteuerung, weil ihre Leistung aus einem Jahr vor
 * dem Wechsel zum Kleinunternehmer stammt (Abschn. 19.7 Abs. 5 UStAE, #2938)? Für die EÜR (Anleitung zur Anlage EÜR 2026,
 * Zeile 12): Dann zählt sie wie bei Regelbesteuerung, nicht als Einnahme als Kleinunternehmer. Eine Leistung im Jahr der Zahlung
 * zählt nie dazu: Der Wechsel zum Kleinunternehmer gilt ab dem 1. Januar, und was vor einem Wechsel zur Regelbesteuerung mitten
 * im Jahr vereinnahmt wird, bleibt nach § 19 steuerfrei (ebenda).
 */
export function regelbesteuertVorWechsel(stand: KleinunternehmerStand, leistung: Leistungsangabe, zahlungsjahr: number): boolean {
  const tag = leistungsdatum(leistung);
  return Number(tag.slice(0, 4)) < zahlungsjahr && !kleinunternehmerFuerLeistungstag(stand, tag);
}

/** `kleinunternehmerFuerLeistungstag` für den Tag, an dem die Leistung einer Rechnung ausgeführt wurde (`leistungsdatum`) */
export function kleinunternehmerBeiLeistung(stand: KleinunternehmerStand, leistung: Leistungsangabe): boolean {
  return kleinunternehmerFuerLeistungstag(stand, leistungsdatum(leistung));
}

/**
 * Kleinunternehmer beim Bezug einer Eingangsleistung (#3124): Den Vorsteuerabzug entscheidet der Stand an dem Tag, an dem die
 * Leistung ausgeführt wurde, nicht der Eingang der Rechnung (Abschn. 15.1 Abs. 5 Satz 2 und 6, Abs. 6 Satz 1 UStAE), also
 * `leistungsdatum`, ohne Angabe das Belegdatum. Eine Leistung über einen Zeitraum ist mit seinem Ende ausgeführt, auch wenn er
 * über einen Wechsel reicht (Abschn. 13.1 Abs. 3 Satz 2 UStAE), wie bei Rechnungen (#2014); vereinbarte Teilleistungen
 * (Abschn. 15.2 Abs. 2 Satz 11 UStAE) kennt Haben nicht.
 */
export function kleinunternehmerBeimBezug(stand: KleinunternehmerStand, leistung: Leistungsangabe): boolean {
  return kleinunternehmerAm(stand, leistungsdatum(leistung));
}

/**
 * Für die Formulare: ob die Leistung unter § 19 fällt, auch nach einem Wechsel in die eine oder andere Richtung (#2014,
 * #2938); fehlt jedes Datum, undefined. Das Ergebnis geht als `kleinunternehmerAmLeistungstag` an outgoingTaxIssues.
 */
export function kleinunternehmerNachWechsel(stand: KleinunternehmerStand, leistung: Leistungsangabe): boolean | undefined {
  if (!leistungsdatum(leistung)) return undefined;
  return kleinunternehmerBeiLeistung(stand, leistung);
}

/** Status am Ende des Monats, in dem `date` liegt, wie die Voranmeldung ihn liest */
export function kleinunternehmerImMonat(stand: KleinunternehmerStand, date: string): boolean {
  const monatsende = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).toISOString().slice(0, 10);
  return kleinunternehmerAm(stand, monatsende);
}

/**
 * Beginn des letzten Abschnitts als Kleinunternehmer; null, wenn es keinen gibt oder er ohne Anfang ist. Ein Tag für
 * „Regelbesteuerung ab“ davor beträfe einen früheren Wechsel, nicht den letzten, und wird abgelehnt.
 */
export function letztesEinschalten(stand: KleinunternehmerStand): string | null {
  return kleinunternehmerVerlauf(stand).findLast((a) => a.value)?.von ?? null;
}

/**
 * Die Tage, an denen `neu` einen anderen Stand ergibt als `alt`, zusammenhängend; `von` null ohne Anfang, `bis` null ohne
 * Ende (beide einschließlich). Für die Sperre beim Ändern von „Regelbesteuerung ab“: In diesen Tagen darf nichts
 * festgehalten sein.
 */
export function abweichendeZeitraeume(alt: KleinunternehmerStand, neu: KleinunternehmerStand): { von: string | null; bis: string | null }[] {
  const a = kleinunternehmerVerlauf(alt);
  const n = kleinunternehmerVerlauf(neu);
  const grenzen = [...new Set([...a, ...n].map((x) => x.von).filter((von): von is string => von !== null))].sort();
  const starts: (string | null)[] = [null, ...grenzen];
  const zeitraeume: { von: string | null; bis: string | null }[] = [];
  starts.forEach((von, i) => {
    const next = starts[i + 1];
    const tag = von ?? (next ? vortag(next) : "0001-01-01");
    if (standIn(a, tag).value === standIn(n, tag).value) return;
    const bis = next ? vortag(next) : null;
    const letzter = zeitraeume.at(-1);
    if (letzter && letzter.bis !== null && von !== null && vortag(von) === letzter.bis) letzter.bis = bis;
    else zeitraeume.push({ von, bis });
  });
  return zeitraeume;
}

/**
 * „Regelbesteuerung ab“ nach dem Speichern der Firmendaten oder der Einrichtung. Als Kleinunternehmer keiner (CHECK
 * company_regelbesteuerung_ab). Ohne Angabe beim Ausschalten keiner, dann gilt der Tag der Umstellung wie bisher; ohne
 * Angabe sonst bleibt der bisherige. Ein angegebener Tag lässt sich verschieben, nicht wieder entfernen: Ohne ihn zählte
 * der Wechsel ab dem Tag der Umstellung, und die Zeit dazwischen bekäme still einen anderen Stand.
 */
export function regelbesteuerungAbNach(
  bisher: { kleinunternehmer: boolean; regelbesteuerungAb: string | null },
  next: { kleinunternehmer: boolean; regelbesteuerungAb?: string | null },
): string | null {
  if (next.kleinunternehmer) return null;
  if (next.regelbesteuerungAb) return next.regelbesteuerungAb;
  return bisher.kleinunternehmer ? null : bisher.regelbesteuerungAb;
}
