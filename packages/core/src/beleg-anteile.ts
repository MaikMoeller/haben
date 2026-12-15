import { anteilInCent, roundHalfAwayFromZero, splitPrivateShare, type BasisPoints, type Cents, type Prozent } from "./money.ts";
import { PRIVATENTNAHME } from "./kontenplan.ts";
import type { TaxShare } from "./steueranteile.ts";

/*
 * Die Anteile eines Belegs an einer Stelle (#1975).
 *
 * Ob ein Betrag eines Belegs betrieblich ist oder zur Entnahme gehört, kam bisher an vielen Stellen aus derselben
 * Prozentrechnung auf `documents.private_share`, je Stelle als eigene Fassung: `splitPrivateShare(x, p).business`,
 * `geschaeftlich()` in vorsteuer-anteile.ts, `business()` in vorsteuer-belege.ts, `privatJeErwerbssatz()` in
 * alte-belegbuchung.ts. Hier steht die Rechnung einmal. Wer den Anteil eines Betrags am Beleg braucht, nimmt diese
 * Funktionen statt selbst zu rechnen.
 *
 * Gerundet wird der private Teil, der betriebliche ist die Differenz (splitPrivateShare in money.ts): Beide zusammen
 * ergeben centgenau den Ausgangsbetrag, und der gerundete Betrag ist der, dessen Prozentsatz in der Beschreibung steht.
 * Die Rundungsgruppe ist dabei der Steuersatz samt privatem Anteil, nicht die Zeile (#3035): Hat ein Beleg mehrere
 * Positionen desselben Satzes und desselben Anteils, rechnet bruttoAnteileGruppe den Anteil einmal aus der Summe und verteilt
 * den Rest nach dem größten Rest. Sonst hinge die EÜR-Zeile davon ab, in wie viele Zeilen der Beleg geschnitten ist.
 * Ein Privatanteil ist eine Entnahme (§ 4 Abs. 1 Satz 2, § 12 Nr. 1 EStG), keine Betriebsausgabe, und trägt keine
 * abziehbare Vorsteuer: § 15 Abs. 1 Satz 1 Nr. 1 UStG verlangt die betriebliche Verwendung.
 */

/** Betrieblicher und privater Teil eines Betrags am Beleg, wie beim Buchen gerundet */
export function belegAnteile(betrag: Cents, privateShare: Prozent): { business: Cents; private: Cents } {
  return splitPrivateShare(betrag, privateShare);
}

/** Netto und Steuer eines Teils */
export interface NettoSteuer {
  net: Cents;
  tax: Cents;
}

const zwischen = (wert: number, von: number, bis: number) => Math.min(Math.max(wert, von), bis);

/**
 * Privatanteil einer Position oder eines Satzes vom Brutto, nach der Regel der Steuerberatung (#1975, ADR
 * privatanteil-rundung.md): Der private Teil ist der kaufmännisch gerundete Anteil am Brutto, seine Steuer der kaufmännisch
 * gerundete Anteil an der Steuer des Betrags (§ 15 Abs. 4 UStG teilt die Vorsteuer, nicht das Brutto), sein Netto der Rest.
 * Betrieblich ist der Rest von Netto und Steuer, abziehbar also die Steuer des Betrags minus die der Entnahme. Die
 * Vorsteuer und damit Kz 66 sind dieselben wie bei Netto und Steuer je für sich gerundet (belegAnteile); nur das Netto der
 * Entnahme kann um einen Cent abweichen, damit ihr Brutto der gerundete Anteil am Brutto ist.
 *
 * Die Steuer der Entnahme bleibt zwischen 0 und der Steuer des Betrags und ihr Netto zwischen 0 und seinem Netto, auch
 * wenn die Steuer laut Rechnung nicht zum Satz passt. Eine Gutschrift ist gespiegelt; Netto und Steuer mit verschiedenen
 * Vorzeichen teilt belegAnteile je für sich.
 */
export function bruttoAnteile(betrag: NettoSteuer, privateShare: Prozent): { business: NettoSteuer; private: NettoSteuer } {
  return teileBrutto(betrag, (cents) => anteilInCent(cents, privateShare));
}

/** Der private Anteil einer Position: ein Prozentsatz oder ein Anteil an einem Betrag (B2), noch ungerundet (#3035) */
export type Privatanteil = { prozent: Prozent } | { teil: Cents; gesamt: Cents };

/** Ein genauer Anteil als Bruch; das Vorzeichen steht im Zähler */
interface Bruch {
  zaehler: bigint;
  nenner: bigint;
}

const betragsGanz = (n: number) => BigInt(Math.abs(n));

/** Kaufmännisch gerundet: halbe Cent vom Null weg */
const rundeBruch = ({ zaehler, nenner }: Bruch): Cents =>
  Number((zaehler < 0n ? -1n : 1n) * ((2n * (zaehler < 0n ? -zaehler : zaehler) + nenner) / (2n * nenner)));

const ggt = (a: bigint, b: bigint): bigint => (b === 0n ? a : ggt(b, a % b));

/**
 * Der genaue Anteil eines Betrags (#3035). Beim Verhältnis zählt der Betrag ohne Vorzeichen (bruttoAnteileNachBetrag);
 * ein Nenner 0 teilt nichts.
 */
function bruchVon(anteil: Privatanteil, cents: Cents): Bruch {
  if ("prozent" in anteil) return { zaehler: BigInt(cents) * BigInt(Math.round(anteil.prozent * 100)), nenner: 10_000n };
  if (anteil.gesamt === 0) return { zaehler: 0n, nenner: 1n };
  return { zaehler: betragsGanz(cents) * betragsGanz(anteil.teil) * BigInt(Math.sign(cents)), nenner: betragsGanz(anteil.gesamt) };
}

/** Der gerundete Anteil eines Betrags, wie ihn eine einzelne Position trägt */
const anteilVon = (anteil: Privatanteil, cents: Cents): Cents => rundeBruch(bruchVon(anteil, cents));

/** Die Summe genauer Anteile, auf einen gemeinsamen Nenner gebracht */
function summeBruch(bruche: readonly Bruch[]): Bruch {
  const nenner = bruche.reduce((d, b) => (d / ggt(d, b.nenner)) * b.nenner, 1n);
  return { zaehler: bruche.reduce((summe, b) => summe + b.zaehler * (nenner / b.nenner), 0n), nenner };
}

/** Eine Zeile einer Rundungsgruppe: ihr genauer Anteil, ihr Betrag (entscheidet den Gleichstand) und ihr Bereich */
interface Restzeile {
  bruch: Bruch;
  betrag: Cents;
  von: Cents;
  bis: Cents;
}

/**
 * Verteilt `ziel` Cent auf Zeilen nach ihren genauen Anteilen (#3035): Jede bekommt ihren abgerundeten Anteil, die
 * fehlenden Cent die Zeilen mit dem größten Rest — bei Gleichstand die betragsmäßig größere, dann die frühere. `von` und
 * `bis` halten jede Zeile in ihrem Bereich; was über den Bereich hinausgeht, tragen die übrigen.
 */
function reiheNachRest(richtung: Cents, teile: readonly Cents[], reste: readonly bigint[], zeilen: readonly Restzeile[]): number[] {
  return zeilen
    .map((_, i) => i)
    .filter((i) => (richtung > 0 ? teile[i]! < zeilen[i]!.bis : teile[i]! > zeilen[i]!.von))
    .sort((a, b) => {
      const rest = richtung > 0 ? reste[b]! - reste[a]! : reste[a]! - reste[b]!;
      if (rest !== 0n) return rest > 0n ? 1 : -1;
      const nachBetrag = Math.abs(zeilen[b]!.betrag) - Math.abs(zeilen[a]!.betrag);
      return nachBetrag !== 0 ? nachBetrag : a - b;
    });
}

const platz = (richtung: Cents, teile: readonly Cents[], zeilen: readonly Restzeile[], i: number): Cents =>
  richtung > 0 ? zeilen[i]!.bis - teile[i]! : teile[i]! - zeilen[i]!.von;

/**
 * Gibt den Rest aus (#3035): Innerhalb einer Runde bekommt jede Zeile mit Platz einen Cent, danach entscheidet die neue
 * Lage die Reihenfolge neu. Volle Runden, in denen keine Zeile an ihre Grenze stößt, gehen auf einmal; so endet der
 * Aufruf, sobald keine Zeile mehr Platz hat.
 */
function verteileRest(offen: Cents, teile: readonly Cents[], reste: readonly bigint[], zeilen: readonly Restzeile[]): Cents[] {
  if (offen === 0) return [...teile];
  const richtung = Math.sign(offen);
  const reihe = reiheNachRest(richtung, teile, reste, zeilen);
  // Keine Zeile hat mehr Platz: der Rest bleibt, wo er ist
  if (reihe.length === 0) return [...teile];
  const voll = Math.min(Math.floor(Math.abs(offen) / reihe.length), Math.min(...reihe.map((i) => platz(richtung, teile, zeilen, i))));
  const zwischen = [...teile];
  reihe.forEach((i) => {
    zwischen[i] = zwischen[i]! + richtung * voll;
  });
  const uebrig = offen - richtung * voll * reihe.length;
  if (uebrig === 0) return zwischen;
  // Ein Rest, der kürzer ist als die Reihe, geht an die ersten Zeilen mit Platz und ist damit aufgebraucht
  const naechste = reiheNachRest(richtung, zwischen, reste, zeilen).slice(0, Math.abs(uebrig));
  naechste.forEach((i) => {
    zwischen[i] = zwischen[i]! + richtung;
  });
  return verteileRest(uebrig - richtung * naechste.length, zwischen, reste, zeilen);
}

/**
 * Verteilt `ziel` Cent auf Zeilen nach ihren genauen Anteilen (#3035): Jede bekommt ihren abgerundeten Anteil, die
 * fehlenden Cent die Zeilen mit dem größten Rest — bei Gleichstand die betragsmäßig größere, dann die frühere. `von` und
 * `bis` halten jede Zeile in ihrem Bereich; was über den Bereich hinausgeht, tragen die übrigen.
 */
function verteileNachRest(ziel: Cents, zeilen: readonly Restzeile[]): Cents[] {
  const nenner = zeilen.reduce((d, z) => (d / ggt(d, z.bruch.nenner)) * z.bruch.nenner, 1n);
  const zaehler = zeilen.map((z) => z.bruch.zaehler * (nenner / z.bruch.nenner));
  const reste = zaehler.map((z) => z % nenner);
  const teile = zaehler.map((z, i) => Math.min(Math.max(Number((z - reste[i]!) / nenner), zeilen[i]!.von), zeilen[i]!.bis));
  return verteileRest(ziel - teile.reduce((summe, teil) => summe + teil, 0), teile, reste, zeilen);
}

/** B2 mit dem Verhältnis zweier Bruttobeträge in Belegwährung, ohne Zwischenrundung auf Prozent. */
export function bruttoAnteileNachBetrag(betrag: NettoSteuer, teil: Cents, gesamt: Cents) {
  return teileBrutto(betrag, (cents) => anteilVon({ teil, gesamt }, cents));
}

function teileBrutto({ net, tax }: NettoSteuer, anteil: (betrag: Cents) => Cents) {
  if ((net < 0 && tax > 0) || (net > 0 && tax < 0)) {
    const privat = { net: anteil(net), tax: anteil(tax) };
    return { business: { net: net - privat.net, tax: tax - privat.tax }, private: privat };
  }
  const vorzeichen = net + tax < 0 ? -1 : 1;
  const [n, t] = [Math.abs(net), Math.abs(tax)];
  const brutto = anteil(n + t);
  const steuer = zwischen(anteil(t), Math.max(0, brutto - n), Math.min(t, brutto));
  // + 0 macht aus −0 eine 0, damit eine gespiegelte 0 gleich 0 bleibt
  const privat = { net: vorzeichen * (brutto - steuer) + 0, tax: vorzeichen * steuer + 0 };
  return { business: { net: net - privat.net, tax: tax - privat.tax }, private: privat };
}

/** Eine Position einer Rundungsgruppe: ihr Betrag und ihr privater Anteil (#3035) */
export interface Gruppenzeile {
  betrag: NettoSteuer;
  anteil: Privatanteil;
}

/**
 * Der zweite Teil des Gruppenschlüssels (#3035): Positionen desselben Steuersatzes runden nur bei gleichem privatem Anteil
 * gemeinsam. Ein Verhältnis `teil/gesamt` wird dafür auf einen gemeinsamen Nenner gebracht, damit 1/2 und 2/4 dieselbe
 * Gruppe sind.
 */
function anteilSchluessel(anteil: Privatanteil): string {
  if ("prozent" in anteil) return `prozent:${Math.round(anteil.prozent * 100)}`;
  if (anteil.gesamt === 0) return "anteil:0";
  const g = ggt(betragsGanz(anteil.teil), betragsGanz(anteil.gesamt));
  return `anteil:${BigInt(anteil.teil) / g}/${betragsGanz(anteil.gesamt) / g}`;
}

/**
 * Privatanteil mehrerer Positionen desselben Steuersatzes und desselben privaten Anteils (#3035, ADR
 * privatanteil-rundung.md): Gerundet wird einmal für die Gruppe, nicht je Zeile. Privat ist der kaufmännisch gerundete
 * Anteil am Brutto der Gruppe, seine Steuer der gerundete Anteil an ihrer Steuer, betrieblich der Rest — dieselbe Regel wie
 * bruttoAnteile, nur über die Summe. Verteilt wird nach dem größten Rest: Jede Position bekommt ihren abgerundeten Anteil,
 * die fehlenden Cent die Positionen mit dem größten Rest, bei Gleichstand die betragsmäßig größere und dann die frühere. So
 * trifft die Summe den Anteil des Gesamtbetrags, und keine Position weicht mehr als einen Cent von ihrem genauen Anteil ab.
 *
 * Der Gruppenschlüssel ist Steuersatz **und** privater Anteil: Zeilen mit einem anderen Anteil runden je für sich bzw. in
 * ihrer eigenen Gruppe (#3035). Sonst wanderte der Cent von einem Aufwandskonto aufs andere — Telefon zu 40 % und Miete zu
 * 25 % im selben Satz —, und die Übereinstimmung mit dem Prozentsatz am Beleg gäbe es nur bei gleichem Anteil. Der
 * Steuersatz kommt von den Aufrufern, die Zeilen je Satz übergeben.
 *
 * Eine Position und gemischte Vorzeichen rechnet jede Zeile für sich (bruttoAnteile): Heben sich Plus und Minus im selben
 * Satz auf, trüge die eine Zeile den Anteil der anderen.
 */
export function bruttoAnteileGruppe(zeilen: readonly Gruppenzeile[]): { business: NettoSteuer; private: NettoSteuer }[] {
  const gruppen = new Map<string, number[]>();
  zeilen.forEach((zeile, i) => {
    const schluessel = anteilSchluessel(zeile.anteil);
    gruppen.set(schluessel, [...(gruppen.get(schluessel) ?? []), i]);
  });
  const ergebnis: { business: NettoSteuer; private: NettoSteuer }[] = zeilen.map(() => ({
    business: { net: 0, tax: 0 },
    private: { net: 0, tax: 0 },
  }));
  for (const indizes of gruppen.values()) {
    const teile = gruppeRunden(indizes.map((i) => zeilen[i]!));
    indizes.forEach((i, k) => {
      ergebnis[i] = teile[k]!;
    });
  }
  return ergebnis;
}

/** Eine Gruppe mit einem privaten Anteil: die Rundung einer Zeilenmenge desselben Satzes (#3035) */
function gruppeRunden(zeilen: readonly Gruppenzeile[]): { business: NettoSteuer; private: NettoSteuer }[] {
  const einzeln = (zeile: Gruppenzeile) => teileBrutto(zeile.betrag, (cents) => anteilVon(zeile.anteil, cents));
  const vorzeichen = Math.sign(zeilen.reduce((summe, z) => summe + z.betrag.net + z.betrag.tax, 0));
  const gleich = (b: NettoSteuer) => (b.net === 0 || Math.sign(b.net) === vorzeichen) && (b.tax === 0 || Math.sign(b.tax) === vorzeichen);
  if (zeilen.length <= 1 || vorzeichen === 0 || !zeilen.every((z) => gleich(z.betrag))) return zeilen.map(einzeln);
  // Gerechnet wird mit den Beträgen ohne Vorzeichen, das Vorzeichen kommt am Ende daran: So ist eine Gutschrift genau die
  // gespiegelte Buchung, auch wenn ein halber Cent zu verteilen ist.
  const betraege = zeilen.map((z) => ({ net: Math.abs(z.betrag.net), tax: Math.abs(z.betrag.tax) }));
  const summe = (feld: "net" | "tax") => betraege.reduce((s, b) => s + b[feld], 0);
  const bruttoZiel = rundeBruch(summeBruch(zeilen.map((z, i) => bruchVon(z.anteil, betraege[i]!.net + betraege[i]!.tax))));
  // Wie bei einer Position reicht die Steuer der Entnahme nicht über ihr Brutto und lässt der Position kein negatives Netto
  const steuerZiel = zwischen(
    rundeBruch(summeBruch(zeilen.map((z, i) => bruchVon(z.anteil, betraege[i]!.tax)))),
    Math.max(0, bruttoZiel - summe("net")),
    Math.min(summe("tax"), bruttoZiel),
  );
  const brutto = verteileNachRest(
    bruttoZiel,
    zeilen.map((z, i) => ({
      bruch: bruchVon(z.anteil, betraege[i]!.net + betraege[i]!.tax),
      betrag: betraege[i]!.net + betraege[i]!.tax,
      von: 0,
      bis: betraege[i]!.net + betraege[i]!.tax,
    })),
  );
  const steuer = verteileNachRest(
    steuerZiel,
    zeilen.map((z, i) => ({
      bruch: bruchVon(z.anteil, betraege[i]!.tax),
      betrag: betraege[i]!.tax,
      von: Math.max(0, brutto[i]! - betraege[i]!.net),
      bis: Math.min(betraege[i]!.tax, brutto[i]!),
    })),
  );
  return zeilen.map((z, i) => {
    // + 0 macht aus −0 eine 0, damit eine gespiegelte 0 gleich 0 bleibt
    const privat = { net: vorzeichen * (brutto[i]! - steuer[i]!) + 0, tax: vorzeichen * steuer[i]! + 0 };
    return { business: { net: z.betrag.net - privat.net, tax: z.betrag.tax - privat.tax }, private: privat };
  });
}

/** Der betriebliche Teil: Aufwand und, soweit abziehbar, Vorsteuer */
export function betrieblicherAnteil(betrag: Cents, privateShare: Prozent): Cents {
  return privateShare === 0 ? betrag : splitPrivateShare(betrag, privateShare).business;
}

/** Der private Teil: Entnahme, brutto auf das Entnahmekonto, ohne Vorsteuer */
export function privaterAnteil(betrag: Cents, privateShare: Prozent): Cents {
  return privateShare === 0 ? 0 : splitPrivateShare(betrag, privateShare).private;
}

/**
 * Ob der Beleg überhaupt einen privaten Anteil trägt; die Sperren (Skonto) fragen so daneben. Die Spalte ist auf 0 bis
 * 100 begrenzt (`documents_private_share_range`), deshalb ist das dasselbe wie `> 0`; eine Entnahmezeile zählt auch,
 * wenn kein Prozentwert am Beleg steht (#1975).
 */
export function hatPrivatanteil(privateShare: Prozent | null | undefined, zeilen: readonly Anteilszeile[] = []): boolean {
  return (privateShare ?? 0) !== 0 || zeilen.some((zeile) => zeile.category === PRIVATENTNAHME);
}

/** Eine Zeile eines Belegs, soweit der Anteil sie braucht */
export interface Anteilszeile {
  category: string;
  taxRate: BasisPoints;
  net: Cents;
  tax: Cents;
}

/**
 * Was ein Beleg an Privatem trägt, aufgelöst nach Steuersatz: der Prozentwert am Beleg (Altbestand) oder die Summe
 * seiner Zeilen `privatentnahme`. Entnahmezeilen haben Vorrang; dann ist `privateShare` 0.
 */
export interface BelegPrivat {
  /** Anteil am ganzen Beleg in Prozent; 0, sobald der Beleg Entnahmezeilen trägt */
  privateShare: Prozent;
  /** Netto und Steuer der Entnahmezeilen je Steuersatz, absteigend nach Satz */
  entnahme: readonly TaxShare[];
}

/** Der Privatanteil eines Belegs aus seinen Zeilen; ohne Entnahmezeilen gilt der Prozentwert am Beleg (#1975) */
export function belegPrivat(privateShare: Prozent | null | undefined, zeilen: readonly Anteilszeile[] = []): BelegPrivat {
  const je = new Map<BasisPoints, { base: Cents; tax: Cents }>();
  for (const zeile of zeilen) {
    if (zeile.category !== PRIVATENTNAHME) continue;
    const satz = je.get(zeile.taxRate) ?? { base: 0, tax: 0 };
    je.set(zeile.taxRate, { base: satz.base + zeile.net, tax: satz.tax + zeile.tax });
  }
  if (je.size === 0) return { privateShare: privateShare ?? 0, entnahme: [] };
  return {
    privateShare: 0,
    entnahme: [...je.entries()].sort(([a], [b]) => b - a).map(([rate, satz]) => ({ rate, ...satz })),
  };
}

/** Ob der Beleg Entnahmezeilen trägt; dann gilt der Prozentwert am Beleg nicht mehr */
export function hatEntnahme(privat: BelegPrivat): boolean {
  return privat.entnahme.length > 0;
}

/**
 * Der betriebliche Teil eines Nettobetrags dieses Steuersatzes. Mit Entnahmezeilen ist es die Differenz zu ihrem Netto,
 * sonst der gerundete Anteil nach dem Prozentwert am Beleg. `gesamt` ist der volle Betrag des Satzes am Beleg; nur bei
 * einer Teilzahlung kleiner als `betrag` und dann trägt die Entnahme ihren Anteil daran.
 */
export function betrieblichNetto(privat: BelegPrivat, rate: BasisPoints, betrag: Cents, gesamt: Cents = betrag): Cents {
  const entnahme = privat.entnahme.find((satz) => satz.rate === rate)?.base ?? 0;
  if (!hatEntnahme(privat)) return betrieblicherAnteil(betrag, privat.privateShare);
  return betrag - anteilAn(entnahme, betrag, gesamt);
}

/** Der betriebliche, also abziehbare Teil der Steuer dieses Steuersatzes; wie betrieblichNetto */
export function betrieblichSteuer(privat: BelegPrivat, rate: BasisPoints, betrag: Cents, gesamt: Cents = betrag): Cents {
  const entnahme = privat.entnahme.find((satz) => satz.rate === rate)?.tax ?? 0;
  if (!hatEntnahme(privat)) return betrieblicherAnteil(betrag, privat.privateShare);
  return betrag - anteilAn(entnahme, betrag, gesamt);
}

/** Der Teil eines Betrags, der auf die Entnahme entfällt: voll bei ganzem Betrag, sonst anteilig gerundet */
function anteilAn(entnahme: Cents, betrag: Cents, gesamt: Cents): Cents {
  if (gesamt === 0) return 0;
  if (betrag === gesamt) return entnahme;
  return roundHalfAwayFromZero((betrag * entnahme) / gesamt);
}
