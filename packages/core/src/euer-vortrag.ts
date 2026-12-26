import { isSaldenvortrag } from "./datev-eroeffnung.ts";
import type { EuerLineKey } from "./euer.ts";
import { euerZuordnung, sonstigeNachKontoart, type EuerZuordnung } from "./journal-euer.ts";
import type { JournalZeile } from "./journal-kennzahlen.ts";
import type { Cents } from "./money.ts";
import { datumDeutsch } from "./period.ts";
import { istForderungskonto, istOffenerPostenKonto } from "./personenkonten.ts";
import { ACCOUNTS, type Kontenrahmen } from "./posting.ts";
import { steuerWeichtVomSatzAb } from "./steuer-satz.ts";

/*
 * Offene Rechnungen, die ein übernommenes Journal nur als Saldenvortrag kennt: Forderung an 9000 und Umsatzsteuer statt an
 * Erlös und Umsatzsteuer. Ihre Zahlung ist im Jahr des Zuflusses ganz Betriebseinnahme (§ 11 Abs. 1 Satz 1 EStG), netto in
 * Zeile 15 und die Steuer in Zeile 17 (Anleitung zur Anlage EÜR 2026).
 */

type Betragszeile = Pick<JournalZeile, "account" | "debit" | "credit">;

/** Hinweis an einer Zeile der EÜR */
export interface VortragsHinweis {
  text: string;
  zeile: EuerLineKey;
}

const istVereinnahmteUst = (kr: Kontenrahmen, account: string): boolean => euerZuordnung(kr, account, "importZahlung") === "vereinnahmteUst";

const habenSaldo = (zeilen: readonly Betragszeile[]): Cents => zeilen.reduce((s, z) => s + z.credit - z.debit, 0);

/**
 * Die Zeilen der ursprünglichen Rechnung aus ihrem Vortrag: 9000 steht für den Erlös. Nur wenn die Steuer zu einem Satz auf
 * den ganzen Betrag passt, gehört das Netto ganz in Zeile 15; sonst null, denn ein steuerfreier Teil stünde in Zeile 16.
 * Durchlaufende Posten gehören nicht dazu (§ 4 Abs. 3 Satz 2 EStG) und behalten ihre Zeile.
 */
export function vorgetrageneRechnung<Z extends Betragszeile>(kr: Kontenrahmen, buchung: readonly Z[]): Z[] | null {
  const zeilen = buchung.filter((z) => !istOffenerPostenKonto(kr, z.account));
  const vortrag = zeilen.filter((z) => isSaldenvortrag(z.account));
  const steuer = zeilen.filter((z) => istVereinnahmteUst(kr, z.account));
  const durchlaufend = zeilen.filter((z) => z.account === ACCOUNTS[kr].verrechnung);
  if (vortrag.length + steuer.length + durchlaufend.length < zeilen.length) return null;
  const [net, tax] = [habenSaldo(vortrag), habenSaldo(steuer)];
  const satz = tax === 0 ? undefined : ([1900, 700] as const).find((taxRate) => steuerWeichtVomSatzAb([{ taxRate, net, tax }]).length === 0);
  return satz ? zeilen.map((z) => (isSaldenvortrag(z.account) ? { ...z, account: ACCOUNTS[kr].erloese[satz] } : z)) : null;
}

/** Zahlungen auf einen Vortrag, aus dem sich die Rechnung nicht ergibt, zählen nicht; je Stichtag derselbe Text */
export function vortragOhneRechnung(kr: Kontenrahmen, datum: string, buchung: readonly Betragszeile[]): VortragsHinweis {
  const vom = `Saldenvortrag vom ${datumDeutsch(datum)}`;
  // Zeilen, die auch mit 0 € in der EÜR stehen (euer.ts): Sonst fehlte der Hinweis dort
  return buchung.some((z) => istForderungskonto(kr, z.account))
    ? {
        text: `Im ${vom} steht mindestens eine Forderung ohne Umsatzsteuer, die mit 19 % oder 7 % zum ganzen Betrag passt. Ihre Zahlung zählt nicht als Einnahme. Kläre den Betrag mit deiner Steuerberatung.`,
        zeile: "einnahmenSteuerpflichtig",
      }
    : {
        text: `Zahlungen auf Verbindlichkeiten aus dem ${vom} zählen nicht als Ausgabe: Er nennt den Aufwand nicht. Kläre die Beträge mit deiner Steuerberatung.`,
        zeile: "vorsteuer",
      };
}

const ERLOESZEILEN: readonly EuerZuordnung[] = ["einnahmenSteuerpflichtig", "einnahmenKleinunternehmer", "anlagenabgang"];

/** Konten ohne Zeile zählen nur bei GmbH und UG, sonst lehnt der Import sie ab. Als Habensaldo, damit eine Gegenbuchung aufhebt. */
function istErloes(kr: Kontenrahmen, account: string): boolean {
  const zeile = euerZuordnung(kr, account);
  return zeile ? ERLOESZEILEN.includes(zeile) : sonstigeNachKontoart(kr, account, -1) === "sonstigeEinnahmen";
}

/** Erlöse, die das Journal gegen den Saldenvortrag bucht, im Haben positiv: samt Umsatzsteuer, ohne sie und steuerfrei */
export interface Nachbuchung {
  brutto: Cents;
  netto: Cents;
  steuerfrei: Cents;
}

/** Vorgetragene Rechnung oder ihre Zahlung, eine Gutschrift negativ. Lässt der Vortrag sie nicht erkennen, ist nur der Betrag bekannt */
export interface Vortragsposten {
  erloes: Cents;
  steuer: Cents;
  unbekannt: Cents;
}

const betragVon = (x: Nachbuchung | Vortragsposten): Cents => Object.values(x).reduce((s: Cents, betrag: Cents) => s + betrag, 0);

const plus = (a: Nachbuchung, b: Nachbuchung): Nachbuchung => ({
  brutto: a.brutto + b.brutto,
  netto: a.netto + b.netto,
  steuerfrei: a.steuerfrei + b.steuerfrei,
});
const NICHTS: Nachbuchung = { brutto: 0, netto: 0, steuerfrei: 0 };

/**
 * Was eine Buchung an Erlösen gegen den Saldenvortrag bucht, samt ihrer Umsatzsteuer. So bucht eine Kanzlei eine vorgetragene
 * Rechnung nach, damit ihr Erlös zählt; Erfolgssummen mitten im Jahr sehen genauso aus. Mit einem offenen Posten ist es
 * selbst eine Rechnung und zählt erst mit ihrer Zahlung.
 */
export function nachbuchungGegenVortrag(kr: Kontenrahmen, buchung: readonly Betragszeile[]): Nachbuchung {
  if (!buchung.some((z) => isSaldenvortrag(z.account)) || buchung.some((z) => istOffenerPostenKonto(kr, z.account))) return NICHTS;
  const steuerfrei = habenSaldo(buchung.filter((z) => euerZuordnung(kr, z.account) === "einnahmenSteuerfrei"));
  const erloes = habenSaldo(buchung.filter((z) => istErloes(kr, z.account)));
  const steuer = habenSaldo(buchung.filter((z) => istVereinnahmteUst(kr, z.account)));
  // Ohne Erlös ist es nur ein vorgetragener Steuersaldo, und der zählt nicht
  if (erloes === 0) return { ...NICHTS, steuerfrei };
  return steuer === 0 ? { brutto: 0, netto: erloes, steuerfrei } : { brutto: erloes + steuer, netto: 0, steuerfrei };
}

/** Posten aus den Zeilen, die `vorgetrageneRechnung` erkennt */
export const erkannterPosten = (kr: Kontenrahmen, zeilen: readonly Betragszeile[]): Vortragsposten => ({
  erloes: habenSaldo(zeilen.filter((z) => istErloes(kr, z.account))),
  steuer: habenSaldo(zeilen.filter((z) => istVereinnahmteUst(kr, z.account))),
  unbekannt: 0,
});

/** Der Teil von `betrag`, der in `grenze` aufgeht: höchstens so viel und nur mit demselben Vorzeichen */
export const hoechstens = (betrag: Cents, grenze: Cents): Cents => (betrag > 0 ? Math.max(0, Math.min(betrag, grenze)) : Math.min(0, Math.max(betrag, grenze)));

/**
 * Rechnet eine Nachbuchung auf einen Posten an und gibt zurück, was von beiden bleibt. Steuerfreie Erlöse können keine Rechnung sein,
 * deren Vortrag Umsatzsteuer nennt. Mit Umsatzsteuer nachgebucht zählt der ganze Betrag, nicht Erlös und Steuer je für sich: Bei Raten
 * rundet die Kanzlei anders als Haben.
 */
function verrechneNachbuchung(n: Nachbuchung, p: Vortragsposten): { offen: Nachbuchung; rest: Vortragsposten } {
  const mitSteuer = p.erloes + p.steuer;
  const brutto = hoechstens(mitSteuer, n.brutto);
  const erloes = brutto === 0 ? 0 : Math.round((brutto * p.erloes) / mitSteuer);
  const netto = hoechstens(p.erloes - erloes, n.netto);
  const teile = [n.brutto - brutto, n.netto - netto, n.steuerfrei];
  // let: was von einem Posten bleibt, dessen Erlös der Vortrag nicht nennt; er nimmt jede Art von Nachbuchung auf
  let unbekannt = p.unbekannt;
  const [b, o, f] = teile.map((teil) => {
    const abzug = hoechstens(unbekannt, teil);
    unbekannt -= abzug;
    return teil - abzug;
  });
  return { offen: { brutto: b!, netto: o!, steuerfrei: f! }, rest: { erloes: p.erloes - erloes - netto, steuer: p.steuer - (brutto - erloes), unbekannt } };
}

/** Nachbuchungen ohne die Paare, die sich genau aufheben: Dort nimmt eine Gegenbuchung die andere zurück */
function ohneGegenbuchungen(nachbuchungen: readonly Nachbuchung[]): Nachbuchung[] {
  const uebrig: Nachbuchung[] = [];
  for (const n of nachbuchungen) {
    const gegen = uebrig.findIndex((u) => u.brutto === -n.brutto && u.netto === -n.netto && u.steuerfrei === -n.steuerfrei);
    if (gegen < 0) uebrig.push(n);
    else uebrig.splice(gegen, 1);
  }
  return uebrig;
}

/** Steuersatz eines Postens in Prozent, 0 ohne erkannte Rechnung */
const prozent = (p: Vortragsposten): number => (p.erloes === 0 ? 0 : Math.round((p.steuer * 100) / p.erloes));

/**
 * Rechnet die Nachbuchungen eines Jahres auf Posten an. Zu welcher Rechnung eine gehört, sagt das Journal nicht. Der höchste Steuersatz
 * kommt zuerst: Dort lässt ein samt Steuer gebuchter Erlös am meisten Platz für Erlöse ohne Steuer, und alles geht auf. Bei gleichem
 * Satz ist die Reihenfolge für die Summe gleich. Negative gehen zuerst auf Gutschriften, der Rest mindert die übrigen Nachbuchungen.
 * Gleich hohe Gegenbuchungen heben sich erst auf, wenn sonst etwas offen bliebe: Neben einer Rechnung kann es eine Gutschrift sein.
 */
export function verrechneNachbuchungen(
  nachbuchungen: readonly Nachbuchung[],
  posten: readonly Vortragsposten[],
): { rest: Vortragsposten[]; verrechnet: Cents; offen: Nachbuchung } {
  const alle = rechneAn(nachbuchungen, posten);
  return betragVon(alle.offen) === 0 ? alle : rechneAn(ohneGegenbuchungen(nachbuchungen), posten);
}

function rechneAn(einzeln: readonly Nachbuchung[], posten: readonly Vortragsposten[]): { rest: Vortragsposten[]; verrechnet: Cents; offen: Nachbuchung } {
  const rest = [...posten];
  const reihenfolge = [...posten.keys()].sort((a, b) => prozent(posten[b]!) - prozent(posten[a]!));
  // let: noch nicht angerechnete Nachbuchungen, erst die negativen, dann alle übrigen
  let offen = einzeln.filter((n) => betragVon(n) < 0).reduce(plus, NICHTS);
  const anrechnen = (gehoert: (betrag: Cents) => boolean) => {
    for (const i of reihenfolge) {
      if (!gehoert(betragVon(rest[i]!))) continue;
      const ergebnis = verrechneNachbuchung(offen, rest[i]!);
      rest[i] = ergebnis.rest;
      offen = ergebnis.offen;
    }
  };
  anrechnen((betrag) => betrag < 0);
  offen = einzeln.filter((n) => betragVon(n) >= 0).reduce(plus, offen);
  anrechnen(() => true);
  // Ohne Steuer je Rate nachgebucht rundet die Kanzlei anders als Haben: Die Cents gehören zur Steuer derselben Rechnungen
  if (Math.abs(offen.netto) <= einzeln.length)
    for (const [i, p] of rest.entries()) {
      const cents = hoechstens(offen.netto, p.steuer);
      rest[i] = { ...p, steuer: p.steuer - cents };
      offen = { ...offen, netto: offen.netto - cents };
    }
  const verrechnet = posten.reduce((s, p) => s + betragVon(p), 0) - rest.reduce((s, p) => s + betragVon(p), 0);
  return { rest, verrechnet, offen };
}

/**
 * Der Anteil einer Zahlung an den Zeilen der vorgetragenen Rechnung, wenn nur noch `rest` davon zählt: Den übrigen Teil bucht das
 * Journal schon selbst. `anteil` ist im Haben negativ (zahlungsStand); durchlaufende Posten behalten ihren.
 */
export function anteilOhneNachbuchung(kr: Kontenrahmen, zeilen: readonly Betragszeile[], anteil: readonly Cents[], rest: Vortragsposten): Cents[] {
  const uebrig = { erloes: rest.erloes, steuer: rest.steuer };
  return zeilen.map(({ account }, i) => {
    const art = istErloes(kr, account) ? "erloes" : istVereinnahmteUst(kr, account) ? "steuer" : undefined;
    if (!art) return anteil[i]!;
    const zaehlt = hoechstens(-anteil[i]!, uebrig[art]);
    uebrig[art] -= zaehlt;
    return 0 - zaehlt;
  });
}

export const VORTRAG_NACHGEBUCHT: VortragsHinweis = {
  text: "Das übernommene Journal bucht Erlöse gegen den Saldenvortrag, die Haben nicht oder nur zum Teil mit den Zahlungen dieses Jahres auf vorgetragene Rechnungen verrechnen konnte. Ist eine dieser Rechnungen in diesem Jahr nicht bezahlt oder ihr Erlös am Tag des Vortrags gebucht, nimm den Erlös samt Umsatzsteuer mit einer Gegenbuchung am selben Tag im Datenimport zurück und buche ihn am Tag der Zahlung neu. Sind es Erfolgssummen, kläre mit deiner Steuerberatung, ob sie die Zahlungen schon enthalten: Nach dem Tag des Vortrags gebuchte Summen ersetzen die Zahlungen, bis zu diesem Tag gebuchte zählen zusätzlich.",
  zeile: "einnahmenSteuerpflichtig",
};
