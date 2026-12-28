import { euerKostenanteile, type EuerKostenanteil } from "./euer-kostenanteile.ts";
import { euerAusZeilen, istEuerSteueranteil, leereEuerAusJournal, type EuerHerkunft, type EuerKontoBetrag, type EuerKontoZeile } from "./journal-euer.ts";
import type { JournalZeile } from "./journal-kennzahlen.ts";
import { ACCOUNTS } from "./kontenplan.ts";
import { roundHalfAwayFromZero, type Cents } from "./money.ts";
import type { Kontenrahmen } from "./posting.ts";
import { selbstGeschuldeteSteuerzeilen } from "./selbst-geschuldete-steuer.ts";

/*
 * Anteil einer Zahlung an den Zeilen der Rechnung bzw. des Belegs, die sie ausgleicht (#542, Schritt 5b), gerundet wie die
 * Nebenbücher. Getrennt von der Zuordnung der Zeilen (journal-euer.ts).
 */

export type EuerJournalZeile = Pick<JournalZeile, "account" | "debit" | "credit" | "taxCode"> & { kostenanteile?: EuerKostenanteil[] };

const sollSaldo = (z: EuerJournalZeile) => z.debit - z.credit;
const alsZeile = (z: EuerJournalZeile, saldo: Cents): EuerJournalZeile => ({ ...z, debit: saldo > 0 ? saldo : 0, credit: saldo < 0 ? -saldo : 0 });

/** Rest auf die Zeile mit dem größten Betrag, sodass die Anteile genau `ziel` ergeben (wie paidTaxShares) */
function mitRest(anteile: Cents[], betraege: Cents[], ziel: Cents): Cents[] {
  if (anteile.length === 0) return anteile;
  const groesste = betraege.reduce((best, b, i) => (Math.abs(b) > Math.abs(betraege[best]!) ? i : best), 0);
  const rest = ziel - anteile.reduce((s, a) => s + a, 0);
  return anteile.map((a, i) => (i === groesste ? a + rest : a));
}

/**
 * Konten für Beträge der EÜR, die nicht Zeile für Zeile entstehen (Zahlung über das Nebenbuch, #1635): je Zeile der EÜR
 * bzw. nicht abziehbarem Teil anteilig auf die Konten der Buchungszeilen, die bei voller Zahlung in diese Zeile gingen, der Rest auf das größte. Zeilen
 * ohne solches Konto fehlen; der Kontennachweis zeigt sie dann ohne Konto.
 */
export function kontenAnteilig(
  kontenrahmen: Kontenrahmen,
  zeilen: readonly EuerJournalZeile[],
  herkunft: EuerHerkunft,
  betraege: Partial<Record<EuerKontoZeile, Cents>>,
): EuerKontoBetrag[] {
  const voll = euerAusZeilen(kontenrahmen, zeilen, herkunft, leereEuerAusJournal(true)).konten ?? [];
  return (Object.entries(betraege) as [EuerKontoZeile, Cents][]).flatMap(([zeile, betrag]) => {
    const konten = voll.filter((k) => k.zeile === zeile);
    const gesamt = konten.reduce((s, k) => s + k.betrag, 0);
    if (gesamt === 0) return [];
    const anteile = mitRest(
      konten.map((k) => roundHalfAwayFromZero((k.betrag * betrag) / gesamt)),
      konten.map((k) => k.betrag),
      betrag,
    );
    return konten.map((k, i) => {
      const anteil = anteile[i]!;
      const kostenanteile = euerKostenanteile(k.kostenanteile, anteil);
      return { ...k, betrag: anteil, ...(kostenanteile ? { kostenanteile } : {}) };
    });
  });
}

/**
 * Anteil (Soll − Haben) jeder Zeile, wenn `bezahlt` von `gesamt` ausgeglichen ist, gerundet wie paidTaxShares: erst die
 * Steuer, das Übrige ist Netto, der Rest auf die größte Zeile. Die selbst geschuldete Steuer (§ 13b, Erwerb) rundet für sich:
 * Sie steckt nicht im Zahlbetrag, und ein Rest des Nettos auf ihrer Zeile fehlte im Aufwand. Ebenso die Kaution (#1664), sonst
 * wiche das Entgelt um einen Cent von paidTaxShares ab. Für den Anteil einer Zahlung
 * gegen das schon Erfasste (wie settlementTaxShares) zieht der Aufrufer die bisherigen Anteile ab.
 */
export function zahlungsStand(
  kontenrahmen: Kontenrahmen,
  zeilen: readonly EuerJournalZeile[],
  gesamt: Cents,
  bezahlt: Cents,
  herkunft: EuerHerkunft = "sonst",
): Cents[] {
  if (gesamt === 0) return zeilen.map(() => 0);
  const anteil = (v: Cents) => roundHalfAwayFromZero((v * bezahlt) / gesamt);
  const selbstGeschuldet = selbstGeschuldeteSteuerzeilen(kontenrahmen, zeilen);
  const gruppen = zeilen.map((z, i) => {
    if (istEuerSteueranteil(kontenrahmen, z, herkunft)) return "steuer";
    if (selbstGeschuldet[i]) return "selbstGeschuldet";
    return z.account === ACCOUNTS[kontenrahmen].erhalteneKautionen ? "kaution" : "netto";
  });
  const zeilenDer = (gruppe: (typeof gruppen)[number]) => zeilen.map((z, i) => ({ i, saldo: sollSaldo(z) })).filter((x) => gruppen[x.i] === gruppe);
  const [steuer, selbst, kaution] = [zeilenDer("steuer"), zeilenDer("selbstGeschuldet"), zeilenDer("kaution")];
  const steuerSumme = anteil(steuer.reduce((s, x) => s + x.saldo, 0));
  const selbstSumme = anteil(selbst.reduce((s, x) => s + x.saldo, 0));
  const kautionSumme = anteil(kaution.reduce((s, x) => s + x.saldo, 0));
  const ergebnis: Cents[] = zeilen.map(() => 0);
  for (const [teil, summe] of [
    [steuer, steuerSumme],
    [selbst, selbstSumme],
    [kaution, kautionSumme],
    // Die Zeilen ohne offenen Posten ergeben zusammen −gesamt; ihr Anteil −bezahlt
    [zeilenDer("netto"), -bezahlt - steuerSumme - selbstSumme - kautionSumme],
  ] as const) {
    const werte = mitRest(
      teil.map((x) => anteil(x.saldo)),
      teil.map((x) => x.saldo),
      summe,
    );
    teil.forEach((x, k) => {
      ergebnis[x.i] = werte[k]!;
    });
  }
  return ergebnis;
}

/**
 * Anteil einer Zahlung (oder Ausbuchung) an den Zeilen der Buchung, die sie ausgleicht (#542, Schritt 5b). `zeilen` sind die
 * Zeilen ohne offenen Posten (ohne Forderungen bzw. Verbindlichkeiten), `gesamt` der offene Posten der Buchung (Soll − Haben,
 * bei einer Rechnung positiv), `betrag` der ausgeglichene Teil mit demselben Vorzeichen, `bisher` was frühere Zahlungen
 * schon ausgeglichen haben.
 *
 * Gerundet wie die Nebenbücher: erst die Steuer anteilig, das Übrige ist Netto, der Rest auf die größte Zeile
 * (paidTaxShares). Mit `bisher` wie settlementTaxShares: der Anteil am dann Ausgeglichenen abzüglich des Anteils davor,
 * sodass alle Zahlungen zusammen genau die Zeilen der Buchung ergeben.
 */
export function zahlungsAnteil(
  kontenrahmen: Kontenrahmen,
  zeilen: readonly EuerJournalZeile[],
  gesamt: Cents,
  betrag: Cents,
  bisher: Cents = 0,
): EuerJournalZeile[] {
  if (gesamt === 0) return [];
  const danach = zahlungsStand(kontenrahmen, zeilen, gesamt, bisher + betrag);
  const davor = bisher === 0 ? zeilen.map(() => 0) : zahlungsStand(kontenrahmen, zeilen, gesamt, bisher);
  return zeilen.map((z, i) => alsZeile(z, danach[i]! - davor[i]!));
}
