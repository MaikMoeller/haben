// Verteilt das Bezahlte einer Rechnung je KOST1, wenn zusammen alles erledigt ist (#4268)

import type { BasisPoints, Cents } from "./money.ts";
import {
  type Kost1Betrag,
  type Kost1JeSatz,
  type Kost1Teil,
  kost1Anteile,
  kost1Negiert,
  kost1Summe,
  korrekturNachKost1,
  nachKost1,
  summeJeKost1,
} from "./steuer-kost1.ts";
import type { TaxShare } from "./steueranteile.ts";

type JeSatz = ReadonlyMap<BasisPoints, readonly Kost1Betrag[]>;
type Satzbetrag = readonly [BasisPoints, Cents];

const summe = (betraege: readonly Kost1Betrag[]) => betraege.reduce((bisher, { betrag }) => bisher + betrag, 0);
const minus = (betraege: readonly Kost1Betrag[]) => betraege.map(({ kost1, betrag }) => ({ kost1, betrag: -betrag }));

/** Brutto je KOST1 zu einem Satz, ohne ihn zu allen */
const brutto = (stand: Kost1JeSatz, rate?: BasisPoints): Kost1Betrag[] =>
  (rate === undefined ? [...stand.values()].flat() : (stand.get(rate) ?? [])).map(({ kost1, base, tax }) => ({ kost1, betrag: base + tax }));

/** Je KOST1, was von `betraege` nach Abzug von `davon` bleibt; wem nichts bleibt, der fehlt */
const uebrig = (betraege: readonly Kost1Betrag[], ...davon: (readonly Kost1Betrag[])[]): Kost1Betrag[] => {
  const alle = [...betraege, ...minus(davon.flat())];
  return summeJeKost1(alle, summe(alle)).filter(({ betrag }) => betrag > 0);
};

/** Je KOST1 aus `a` der kleinere Betrag aus beiden */
const kleinere = (a: readonly Kost1Betrag[], b: readonly Kost1Betrag[]): Kost1Betrag[] =>
  a.map(({ kost1, betrag }) => ({ kost1, betrag: Math.min(betrag, summe(b.filter((x) => x.kost1 === kost1))) }));

/** Teilt `betrag` nach `grenze`, zusammen höchstens so viel */
const hoechstens = (betrag: Cents, grenze: readonly Kost1Betrag[]) => nachKost1(Math.min(betrag, summe(grenze)), grenze);

/** Teilt `betrag` nach der ersten Grenze, was bleibt, nach der nächsten; jede KOST1 bekommt zusammen höchstens die größte */
const nacheinander = (betrag: Cents, grenzen: readonly (readonly Kost1Betrag[])[]) =>
  grenzen.reduce<Kost1Betrag[]>((schon, grenze) => schon.concat(hoechstens(betrag - summe(schon), uebrig(grenze, schon))), []);

/** Je KOST1: was sie zum Satz `weg` abgibt und dafür zum Satz `her` behält */
interface Tausch {
  weg: BasisPoints;
  her: BasisPoints;
  teile: readonly Kost1Betrag[];
}
type JeKost1 = (rate: BasisPoints) => readonly Kost1Betrag[];
const getauscht = (tausche: readonly Tausch[], rate: BasisPoints) =>
  tausche.filter(({ weg, her }) => weg === rate || her === rate).flatMap(({ teile }) => teile);

/**
 * Zu den zu wenig bezahlten Sätzen (`fehlt`) geben zuerst die ab, die dort abgeben dürfen (`darf`) und denen dafür zu einem anderen Satz
 * (`uebrige`) schon mehr als ihr Entgelt zugefallen ist (`zuViel`): Das behalten sie. Damit das möglichst viel ist, kommt zuerst, was eine
 * zu keinem anderen Satz mehr tauschen kann, und danach, was ihr dort ohnehin fehlt (`zuWenig`): So ändert sich nichts, was schon stimmt.
 */
function behalten(fehlt: readonly Satzbetrag[], uebrige: readonly Satzbetrag[], darf: JeKost1, zuViel: JeKost1, zuWenig: JeKost1): Tausch[] {
  const paare = fehlt.flatMap(([weg, offen]) => uebrige.map(([her, frei]) => ({ weg, offen, her, frei })));
  return paare.reduce<Tausch[]>((bisher, { weg, offen, her, frei }, i) => {
    const [zuWeg, zuHer] = [getauscht(bisher, weg), getauscht(bisher, her)];
    const betrag = Math.min(offen - summe(zuWeg), frei - summe(zuHer));
    const spaeter = paare.slice(i + 1);
    const nurHier = kleinere(
      uebrig(darf(weg), zuWeg, ...spaeter.filter((paar) => paar.weg === weg).map((paar) => zuViel(paar.her))),
      uebrig(zuViel(her), zuHer, ...spaeter.filter((paar) => paar.her === her).map((paar) => darf(paar.weg))),
    );
    const kann = kleinere(uebrig(darf(weg), zuWeg), uebrig(zuViel(her), zuHer));
    return bisher.concat({ weg, her, teile: nacheinander(betrag, [nurHier, kleinere(kann, uebrig(zuWenig(weg), zuWeg)), kann]) });
  }, []);
}

/** Verteilt Beträge je Satz nacheinander nach dem, was von `empfaenger` noch offen ist */
const jeSatzVerteilt = (betraege: readonly Satzbetrag[], empfaenger: readonly Kost1Betrag[]) =>
  betraege.reduce<Map<BasisPoints, Kost1Betrag[]>>(
    (bisher, [rate, betrag]) => bisher.set(rate, nachKost1(betrag, uebrig(empfaenger, ...bisher.values()))),
    new Map(),
  );

/**
 * Zu einem Satz, zu dem nichts bezahlt ist, bleibt nichts stehen. Ist dort nach dem Ausgleich noch etwas übrig, etwa ein Nachlass gegen
 * eine andere KOST1, geht es auf die bezahlten Sätze über (`bezahlt`, der höchste Betrag zuerst): Wer dort etwas hat, gibt es ab, was
 * danach fehlt, steht beim ersten im Minus. Brutto behält so jede ihr Entgelt.
 */
function nurBezahlte(verteilt: JeSatz, bezahlt: readonly BasisPoints[]): JeSatz {
  const offen = [...verteilt].filter(([rate]) => !bezahlt.includes(rate)).flatMap(([, betraege]) => betraege);
  const gibt = bezahlt.reduce<Map<BasisPoints, Kost1Betrag[]>>(
    (bisher, rate) => bisher.set(rate, kleinere(uebrig(minus(offen), ...bisher.values()), uebrig(verteilt.get(rate) ?? []))),
    new Map(),
  );
  const imMinus = uebrig(minus(offen), ...gibt.values());
  const ab = bezahlt.map((rate, i) => [rate, [...gibt.get(rate)!, ...(i === 0 ? imMinus : [])]] as const);
  const dafuer = jeSatzVerteilt(
    ab.map(([rate, betraege]) => [rate, summe(betraege)]),
    uebrig(offen),
  );
  return new Map(ab.map(([rate, betraege]) => [rate, [...(verteilt.get(rate) ?? []), ...minus(betraege), ...dafuer.get(rate)!]]));
}

/** Teilt die Steuer eines Satzes nach den Bruttobeträgen (`betraege`, zusammen `base + tax`) */
function mitSteuer({ rate, base, tax }: TaxShare, betraege: readonly Kost1Betrag[]): Kost1Teil[] {
  const teile = summeJeKost1(betraege, base + tax);
  const steuer = korrekturNachKost1(tax, teile, rate, 10_000 + rate);
  return [
    ...teile.map(({ kost1, betrag }) => ({ kost1, base: betrag, tax: 0 })),
    ...steuer.map(({ kost1, betrag }) => ({ kost1, base: -betrag, tax: betrag })),
  ];
}

/**
 * Das Bezahlte (`stand`) je Satz und KOST1, wenn zusammen alles erledigt ist: Brutto ist gezahlt, was nach Korrekturen und Ausbuchungen
 * zu zahlen bleibt (`entgelt`). Jede KOST1 hat dann brutto genau ihr Entgelt. Je Satz geht das oft nicht auf, vor der Verrechnung behält
 * eine Zahlung die Sätze der Rechnung. Darum zählt zu jedem Satz das Entgelt, auch ein Nachlass (im Minus), und nur was zu einem Satz
 * fehlt, kommt aus dem, was zu einem anderen zu viel bezahlt ist: Wer dort weniger hat, bekommt hier genau so viel mehr. Hat jede schon
 * brutto ihr Entgelt und weicht kein Satz mehr ab als nötig, ändert sich nichts. Nur was bei einer steht, die gar kein Entgelt mehr hat,
 * tragen dann die anderen.
 * Bleibt kein Entgelt, gleichen sich zu viel Bezahltes und zu viel Erstattetes nach der `rechnung` aus.
 *
 * Ist nicht alles erledigt, ist das Ergebnis leer.
 */
export function kost1Ausgleich(stand: Kost1JeSatz, entgelt: Kost1JeSatz, rechnung: Kost1JeSatz): Kost1JeSatz {
  if (summe(brutto(stand)) !== summe(brutto(entgelt))) return new Map();
  const mehr = kost1Summe(stand, kost1Negiert(entgelt)!);
  const jeSatz = [...mehr.keys()].toSorted((a, b) => b - a).map((rate): Satzbetrag => [rate, summe(brutto(mehr, rate))]);
  const fehlt = jeSatz.filter(([, betrag]) => betrag < 0).map(([rate, betrag]): Satzbetrag => [rate, -betrag]);
  const uebrige = jeSatz.filter(([, betrag]) => betrag > 0);
  const hat: JeKost1 = (rate) => uebrig(brutto(entgelt, rate));
  const zuWenig: JeKost1 = (rate) => uebrig(minus(brutto(mehr, rate)));
  const nochEntgelt = new Set(uebrig(brutto(entgelt)).map(({ kost1 }) => kost1));
  // Nach einer Erstattung kann einer zu einem Satz mehr fehlen, als sie dort berechnet hat. Das bleibt bei ihr, solange sie überhaupt noch Entgelt hat
  const darf: JeKost1 = (rate) => [
    ...hat(rate),
    ...uebrig(
      zuWenig(rate).filter(({ kost1 }) => nochEntgelt.has(kost1)),
      hat(rate),
    ),
  ];
  const tausche = behalten(fehlt, uebrige, darf, (rate) => uebrig(brutto(mehr, rate)), zuWenig);
  const gesamt = [entgelt, rechnung].map((beleg) => uebrig(brutto(beleg))).find((gewichte) => gewichte.length > 0) ?? [];

  // Was dann noch fehlt, geben alle ab, die zu dem Satz etwas berechnet haben; was über ihr Entgelt hinaus erstattet ist, nach ihm, sonst nach dem ganzen
  const weniger = fehlt.map(([rate, betrag]) => {
    const gibt = nacheinander(betrag, [getauscht(tausche, rate), hat(rate)]);
    return [rate, [...gibt, ...nachKost1(betrag - summe(gibt), hat(rate).length > 0 ? hat(rate) : gesamt)]] as const;
  });
  const dazu = jeSatzVerteilt(
    uebrige.map(([rate, betrag]) => [rate, betrag - summe(getauscht(tausche, rate))]),
    uebrig(
      weniger.flatMap(([, betraege]) => betraege),
      tausche.flatMap(({ teile }) => teile),
    ),
  );
  // Die übrigen Sätze gehen für sich auf und behalten ihr Entgelt
  const verteilt = new Map([
    ...weniger.map(([rate, betraege]) => [rate, [...brutto(entgelt, rate), ...minus(betraege)]] as const),
    ...[...dazu].map(([rate, betraege]) => [rate, [...brutto(entgelt, rate), ...getauscht(tausche, rate), ...betraege]] as const),
  ]);

  const anteile = kost1Anteile(stand);
  const bezahlt = anteile
    .filter(({ rate, base, tax }) => verteilt.has(rate) && base + tax !== 0)
    .toSorted((a, b) => b.base + b.tax - a.base - a.tax || b.rate - a.rate)
    .map(({ rate }) => rate);
  const endgueltig = nurBezahlte(verteilt, bezahlt);
  const zu = (rate: BasisPoints) => (verteilt.has(rate) ? (endgueltig.get(rate) ?? []) : brutto(entgelt, rate));
  return kost1Summe(new Map(anteile.map((anteil) => [anteil.rate, mitSteuer(anteil, zu(anteil.rate))])));
}
