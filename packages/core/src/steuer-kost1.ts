import type { BasisPoints, Cents } from "./money.ts";
import type { TaxShare } from "./steueranteile.ts";
import { euerKostenanteile } from "./euer-kostenanteile.ts";
import type { PostingLine } from "./posting.ts";

/** Ein Betrag je KOST1; `null` ist die Gruppe ohne Kostenstelle */
export interface Kost1Betrag {
  kost1: string | null;
  betrag: Cents;
}

/**
 * Teilt `betrag` nach `gewichte` (je KOST1 zusammengefasst, null ist eine eigene Gruppe, #484). Dieselbe Rechnung wie bei
 * den EÜR-Kostenanteilen (euerKostenanteile): kaufmännisch auf den kumulierten Stand gerundet, die Schlüssel sortiert, die
 * Summe exakt. Die Reihenfolge der Gewichte spielt keine Rolle, einen festen Empfänger des Rests gibt es nicht.
 *
 * Gibt es keine Gewichte oder ergeben sie zusammen 0, bleibt der Betrag ohne Kostenstelle, wie ohne diese Teilung.
 */
export function nachKost1(betrag: Cents, gewichte: readonly Kost1Betrag[]): Kost1Betrag[] {
  const teile = euerKostenanteile(
    gewichte.map(({ kost1, betrag: gewicht }) => ({ kost1, kost2: null, betrag: gewicht })),
    betrag,
  );
  if (!teile) return [{ kost1: null, betrag }];
  return teile.map(({ kost1, betrag: anteil }) => ({ kost1, betrag: anteil }));
}

/**
 * Teil einer Folgebuchung (Zahlung, Ausbuchung): `nachKost1(nachher) − nachKost1(vorher)` je KOST1. `vorher` und `nachher`
 * sind der kumulierte Stand vor und nach der Buchung. Über alle Teilzahlungen aufaddiert ergibt das genau
 * `nachKost1(gesamt)`; ist alles erledigt, steht je KOST1 genau der Betrag aus der ursprünglichen Buchung.
 */
export function kost1Zuwachs(gewichte: readonly Kost1Betrag[], vorher: Cents, nachher: Cents): Kost1Betrag[] {
  const betraege = new Map<string | null, number>();
  for (const { kost1, betrag } of nachKost1(nachher, gewichte)) betraege.set(kost1, (betraege.get(kost1) ?? 0) + betrag);
  for (const { kost1, betrag } of nachKost1(vorher, gewichte)) betraege.set(kost1, (betraege.get(kost1) ?? 0) - betrag);
  return [...betraege].map(([kost1, betrag]) => ({ kost1, betrag })).filter(({ betrag }) => betrag !== 0);
}

/**
 * Fasst Beträge je KOST1 zusammen (Reihenfolge des ersten Auftretens). Was `summe` über die Beträge hinaus fehlt oder
 * zu viel ist, geht auf die Gruppe ohne Kostenstelle, damit die Summe der Zeilen immer `summe` bleibt.
 */
export function summeJeKost1(beitraege: readonly Kost1Betrag[], summe: Cents): Kost1Betrag[] {
  const betraege = new Map<string | null, number>();
  for (const { kost1, betrag } of beitraege) betraege.set(kost1 ?? null, (betraege.get(kost1 ?? null) ?? 0) + betrag);
  const rest = summe - [...betraege.values()].reduce((s, b) => s + b, 0);
  if (rest !== 0) betraege.set(null, (betraege.get(null) ?? 0) + rest);
  return [...betraege].map(([kost1, betrag]) => ({ kost1, betrag })).filter(({ betrag }) => betrag !== 0);
}

/**
 * Die Zeilen einer Steuer, eine je KOST1-Teil (ohne die Teile mit 0). KOST1 steht nur an Teilen mit Kostenstelle, KOST2
 * bleibt leer. Mehrere Teile tragen den Index ihres Satzes als `euerGruppierung`, damit die EÜR die Steuer weiter als eine
 * Zeile rundet; ein einzelner Teil bleibt eine Zeile wie ohne Kostenstelle.
 */
export function steuerzeilen(teile: readonly Kost1Betrag[], satzIndex: number, zeile: (betrag: Cents) => PostingLine): PostingLine[] {
  const nichtLeer = teile.filter(({ betrag }) => betrag !== 0);
  return nichtLeer.map(({ kost1, betrag }) => ({
    ...zeile(betrag),
    ...(kost1 ? { kost1 } : {}),
    ...(nichtLeer.length > 1 ? { euerGruppierung: satzIndex } : {}),
  }));
}

/** Der Teil einer Zahlung oder Ausbuchung, der auf eine KOST1 entfällt: Bemessungsgrundlage und Steuer */
export interface Kost1Teil {
  kost1: string | null;
  base: Cents;
  tax: Cents;
}

/** Teile je Steuersatz, wie die Folgebuchung sie je KOST1 bucht (#484); ohne Eintrag bucht ein Satz wie ohne Kostenstelle */
export type Kost1JeSatz = ReadonlyMap<BasisPoints, readonly Kost1Teil[]>;

/**
 * Die Teile, in die der Anteil eines Satzes zerfällt. Ohne Angabe, ohne eine KOST1 oder wenn die Teile nicht auf den Anteil
 * aufgehen, ein Teil ohne Kostenstelle: Die Summen der Zeilen bleiben dann in jedem Fall die des Anteils.
 */
export function kost1Teile(kost1: Kost1JeSatz | undefined, anteil: Pick<TaxShare, "rate" | "base" | "tax">): Kost1Teil[] {
  const teile = kost1?.get(anteil.rate);
  const geht = teile?.reduce((s, t) => s + t.base, 0) === anteil.base && teile.reduce((s, t) => s + t.tax, 0) === anteil.tax;
  if (!teile || !geht || !teile.some((t) => t.kost1)) return [{ kost1: null, base: anteil.base, tax: anteil.tax }];
  return [...teile];
}

/** KOST1 und, bei mehreren Teilen, der Index des Satzes als `euerGruppierung` für die Zeile eines Teils */
export const kost1Kennung = (teil: Kost1Teil, anzahlTeile: number, satzIndex: number): Pick<PostingLine, "kost1" | "euerGruppierung"> => ({
  ...(teil.kost1 ? { kost1: teil.kost1 } : {}),
  ...(anzahlTeile > 1 ? { euerGruppierung: satzIndex } : {}),
});

/**
 * Die Teile einer Folgebuchung je Satz (Zahlung, Ausbuchung, Kursdifferenz): Bemessungsgrundlage und Steuer des Anteils
 * werden je KOST1 aus dem Zuwachs des kumulierten Stands geteilt (kost1Zuwachs). `gewichte` sind die Erlöse je Satz und KOST1
 * der Rechnung, `vorher` die bis dahin erfassten Anteile. Sätze ohne Gewichte oder ohne jede KOST1 fehlen im Ergebnis und
 * buchen wie ohne Kostenstelle. Über alle Folgebuchungen ergibt das je KOST1 genau die Steuer der ursprünglichen Buchung.
 * `steuerGewichte`: die Steuer je Satz und KOST1, wenn sie schon gebucht ist und auf den Cent zurückgeht (Erstattung nach einem
 * Storno, #3862); aus dem gerundeten Entgelt gerechnet läge sie einen Cent daneben.
 */
export function folgeKost1(
  gewichte: ReadonlyMap<BasisPoints, readonly Kost1Betrag[]>,
  vorher: readonly TaxShare[],
  anteile: readonly TaxShare[],
  steuerGewichte = gewichte,
): Map<BasisPoints, Kost1Teil[]> {
  const ergebnis = new Map<BasisPoints, Kost1Teil[]>();
  for (const { rate, base, tax } of anteile) {
    const g = gewichte.get(rate);
    if (!g?.some(({ kost1 }) => kost1)) continue;
    const summe = (feld: "base" | "tax") => vorher.filter((v) => v.rate === rate).reduce((s, v) => s + v[feld], 0);
    const teile = new Map<string | null, Kost1Teil>();
    const teil = (kost1: string | null) => teile.get(kost1) ?? { kost1, base: 0, tax: 0 };
    for (const feld of ["base", "tax"] as const) {
      const vor = summe(feld);
      const jeKost1 = feld === "base" ? g : (steuerGewichte.get(rate) ?? g);
      for (const z of kost1Zuwachs(jeKost1, vor, vor + (feld === "base" ? base : tax))) teile.set(z.kost1, { ...teil(z.kost1), [feld]: z.betrag });
    }
    ergebnis.set(rate, [...teile.values()]);
  }
  return ergebnis;
}

/** Die Teile mit umgekehrtem Vorzeichen, für die Gegenseite eines Anteils (Minderung statt Zahlung) */
export const kost1Negiert = (kost1: Kost1JeSatz | undefined): Kost1JeSatz | undefined =>
  kost1 && new Map([...kost1].map(([rate, teile]) => [rate, teile.map((t) => ({ kost1: t.kost1, base: -t.base, tax: -t.tax }))]));

/**
 * Die Teile einer Folgebuchung auf einen Beleg (Ausgleich, Freigabe, #484): Bemessungsgrundlage und Steuer des Anteils werden
 * im Verhältnis `gewichte` geteilt, das ist der Stand des Zwischenkontos je Satz und KOST1 vor der Buchung. Ein Ausgleich
 * nimmt davon anteilig weg, der letzte genau den Rest: Das Zwischenkonto endet je KOST1 bei null. Sätze ohne Gewichte oder
 * ohne jede KOST1 fehlen im Ergebnis und buchen wie ohne Kostenstelle.
 */
export function teileNachGewichten(
  gewichte: ReadonlyMap<BasisPoints, readonly Kost1Betrag[]>,
  anteile: readonly Pick<TaxShare, "rate" | "base" | "tax">[],
): Kost1JeSatz {
  const ergebnis = new Map<BasisPoints, Kost1Teil[]>();
  for (const { rate, base, tax } of anteile) {
    const g = gewichte.get(rate);
    if (!g?.some(({ kost1 }) => kost1)) continue;
    const teile = new Map<string | null, Kost1Teil>();
    for (const feld of ["base", "tax"] as const) {
      for (const { kost1, betrag } of nachKost1(feld === "base" ? base : tax, g)) {
        teile.set(kost1, { ...(teile.get(kost1) ?? { kost1, base: 0, tax: 0 }), [feld]: betrag });
      }
    }
    ergebnis.set(rate, [...teile.values()]);
  }
  return ergebnis;
}
