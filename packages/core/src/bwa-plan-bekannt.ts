import { planMonate, type PlanKostenart } from "./bwa-plan.ts";
import type { PlanIst } from "./bwa-plan-vorbelegung.ts";
import type { PlanHerkunft, PlanZeile } from "./bwa-plan-zeilen.ts";
import type { Zeitraum } from "./bwa-zeitraum.ts";
import type { Cents } from "./money.ts";
import { recurrenceParts } from "./recurrence.ts";
import { nthRecurrenceDate } from "./recurring.ts";

/*
 * Was Haben für das Planjahr schon kennt (#1611): Dauerbelege, wiederkehrende Rechnungen, AfA und Darlehenszinsen. Sie stehen
 * auf den Cent im Plan, der Regler gilt nur für den geschätzten Rest. Damit nichts doppelt zählt, fallen ihre Beträge aus dem
 * Vorjahr heraus: die verknüpften immer, dazu ältere Belege desselben Partners, die offenbar derselbe Vertrag sind.
 */

export interface PlanQuellePosten {
  kostenart: PlanKostenart;
  datum: string;
  betrag: Cents;
}

export interface PlanQuelle {
  herkunft: Exclude<PlanHerkunft, "vorjahr" | "hand">;
  /** Dauerbeleg, Vorlage, Anlage oder Darlehen, wie in `PlanIst.quelle` */
  id: string;
  bezeichnung: string;
  /** Beträge im Planjahr; leer, wenn die Quelle dort nichts bringt */
  posten: readonly PlanQuellePosten[];
  /** Warum im Planjahr nichts mehr kommt, etwa „Dauerbeleg beendet“; null, wenn Haben das nicht weiß: Dann gilt das Vorjahr weiter */
  ende: string | null;
  /** Schlüssel des Geschäftspartners (`PlanPartner.schluessel`), um ältere Belege ohne Verknüpfung zu erkennen */
  partner: string | null;
  /** Termine einer Vorlage im Planjahr ab ihrem ersten bekannten, auch nach ihrem Ende; leer bei Anlage und Darlehen */
  termine: readonly string[];
}

/** Fasst Werte nach ihrem Schlüssel zusammen, in der Reihenfolge ihres ersten Auftretens */
export const jeSchluessel = <T, K>(werte: readonly T[], schluessel: (wert: T) => K): Map<K, T[]> => {
  const gruppen = new Map<K, T[]>();
  for (const wert of werte) {
    const key = schluessel(wert);
    const gruppe = gruppen.get(key);
    // Anhängen statt kopieren: Eine Kostenart hat leicht Zehntausende Buchungen
    if (gruppe) gruppe.push(wert);
    else gruppen.set(key, [wert]);
  }
  return gruppen;
};

const summe = (posten: readonly { betrag: Cents }[]) => posten.reduce((s, p) => s + p.betrag, 0);

/** Ein älterer Beleg gilt als derselbe Vertrag, wenn er höchstens ein Viertel vom heutigen Betrag abweicht */
export const aehnlicherBetrag = (betrag: Cents, heutiger: Cents) => Math.abs(betrag - heutiger) * 4 <= Math.abs(heutiger);

/**
 * Ältere Belege von vor dem Anlegen der Vorlage: derselbe Partner, dieselbe Kostenart, ein ähnlicher Betrag, in den Monaten
 * ab ihrem ersten Termin und höchstens so viele wie Termine ohne verknüpften Beleg, die ähnlichsten zuerst. Ein stornierter
 * Beleg belegt keinen Termin: Sein Ersatz ist oft von Hand angelegt. Bei einer beendeten Vorlage zählen nur Belege vor dem
 * ersten verknüpften, und keine, wenn danach weitere von Hand kommen: Dann läuft daneben oder statt ihrer ein Vertrag weiter.
 */
function ohneVerknuepfung(frei: readonly PlanIst[], verknuepft: readonly PlanIst[], quelle: PlanQuelle, monat: (datum: string) => number): PlanIst[] {
  if (quelle.partner === null || quelle.termine.length === 0) return [];
  const ab = Math.min(...quelle.termine.map(monat));
  const vorgaenge = (posten: readonly PlanIst[]) => [...jeSchluessel(posten, (p) => p.vorgang ?? "")].flatMap(([id, teil]) => (id ? [teil] : []));
  const imVertrag = (p: PlanIst) => monat(p.datum) >= ab;
  const gueltige = vorgaenge(verknuepft.filter(imVertrag)).filter((teil) => summe(teil) !== 0);
  const offen = quelle.termine.length - gueltige.length;
  if (offen <= 0) return [];
  const beendet = quelle.posten.length === 0;
  const muster = beendet ? gueltige.flat() : quelle.posten;
  const zahlTermine = beendet ? gueltige.length : new Set(quelle.posten.map((p) => p.datum)).size;
  const ersterVerknuepfter = gueltige.flatMap((teil) => teil.map((p) => p.datum)).sort()[0] ?? "";
  return [...jeSchluessel<PlanIst | PlanQuellePosten, PlanKostenart>(muster, (p) => p.kostenart)].flatMap(([kostenart, posten]) => {
    const heutiger = summe(posten) / zahlTermine;
    const abstand = (teil: readonly PlanIst[]) => Math.abs(summe(teil) - heutiger);
    const passende = vorgaenge(frei.filter((p) => p.kostenart === kostenart && p.partner?.schluessel === quelle.partner && imVertrag(p))).filter((teil) =>
      aehnlicherBetrag(summe(teil), heutiger),
    );
    if (beendet && passende.flat().some((p) => p.datum >= ersterVerknuepfter)) return [];
    return passende
      .sort((a, b) => abstand(a) - abstand(b))
      .slice(0, offen)
      .flat();
  });
}

export interface BekanntesImIst {
  /** Istbeträge, die keine Quelle abdeckt */
  rest: PlanIst[];
  /** Istbeträge, an deren Stelle die Quelle tritt; sie zählen noch, wenn ein Anteil an der Kostenart zu messen ist */
  ersetzt: PlanIst[];
  /** Istbeträge einer Quelle, von der im Planjahr nichts mehr kommt */
  beendet: { quelle: PlanQuelle; grund: string; posten: PlanIst[] }[];
}

/** Teilt die Istbeträge der Basis: was eine bekannte Quelle abdeckt und was zu schätzen bleibt */
export function trenneBekanntes(ist: readonly PlanIst[], quellen: readonly PlanQuelle[], jahr: Zeitraum): BekanntesImIst {
  const lage = new Map(planMonate(jahr).map((monat, i) => [monat.slice(5, 7), i]));
  // Ein Kalendermonat, den das Rumpfjahr nicht hat, liegt vor seinem Beginn
  const monat = (datum: string) => lage.get(datum.slice(5, 7)) ?? -1;
  const jeQuelle = jeSchluessel(ist, (i) => i.quelle ?? null);
  const ersetzt = new Set<PlanIst>();
  const vergeben = new Set<PlanIst>();
  const beendet: BekanntesImIst["beendet"] = [];
  for (const quelle of quellen) {
    const verknuepft = jeQuelle.get(quelle.id) ?? [];
    if (quelle.posten.length === 0 && (quelle.ende === null || verknuepft.length === 0)) continue;
    const frei = ist.filter((i) => i.quelle == null && !vergeben.has(i));
    const posten = [...verknuepft, ...ohneVerknuepfung(frei, verknuepft, quelle, monat)];
    for (const i of posten) vergeben.add(i);
    if (quelle.posten.length > 0) for (const i of posten) ersetzt.add(i);
    else beendet.push({ quelle, grund: quelle.ende!, posten });
  }
  return { rest: ist.filter((i) => !vergeben.has(i)), ersetzt: [...ersetzt], beendet };
}

/** Die Planzeilen einer Kostenart aus den bekannten Quellen, auf den Cent */
export function bekannteZeilen(quellen: readonly PlanQuelle[], kostenart: PlanKostenart, jahr: Zeitraum): PlanZeile[] {
  const monate = planMonate(jahr);
  return quellen.flatMap(({ herkunft, id, bezeichnung, posten }) => {
    const eigene = posten.filter((p) => p.kostenart === kostenart);
    const betraege = monate.map((monat) => summe(eigene.filter((p) => p.datum.slice(0, 7) === monat.slice(0, 7))));
    return betraege.every((b) => b === 0) ? [] : [{ kostenart, herkunft, herkunftId: id, bezeichnung, basis: null, betraege, ausgenommen: null }];
  });
}

/**
 * Termine einer Vorlage von `von` bis `bis`, nicht vor ihrem ersten bekannten (`ab`). Vor `nextDate` rechnet Haben im selben
 * Rhythmus zurück: Für das laufende Jahr zählen auch die Belege, die der Lauf schon angelegt hat.
 */
export function vorlagenTermine(vorlage: { nextDate: string; recurrence: string; anchorDay: number }, ab: string, { von, bis }: Zeitraum): string[] {
  const { nextDate, recurrence, anchorDay } = vorlage;
  const termin = (n: number) => nthRecurrenceDate(nextDate, recurrence, anchorDay, n);
  // Bei Monaten zählt der Monat: Der erste Beleg kann an einem anderen Tag liegen
  const periode = (datum: string) => (recurrenceParts(recurrence).weeks === null ? datum.slice(0, 7) : datum);
  const abBeginn = (datum: string) => datum >= von && periode(datum) >= periode(ab);
  const termine: string[] = [];
  // let: Wie viele Termine es gibt, zeigt erst das Weiterzählen
  for (let n = -1; abBeginn(termin(n)); n--) termine.unshift(termin(n));
  // let: ebenso, vom nächsten Termin an vorwärts
  for (let n = 0; termin(n) <= bis; n++) termine.push(termin(n));
  return termine.filter((datum) => abBeginn(datum) && datum <= bis);
}
