import type { BasisPoints, Cents } from "@haben/core";
import { decimalToCentsGerundet } from "./betrag-lesen.ts";
import type { ExtractedFields, Extraction } from "./extraction-schema.ts";
import { satzAusText, satzText, type ZeileOhneSatz } from "./steuersatz-lesen.ts";

/*
 * Die Betragszeilen der KI-Antwort je Steuersatz: Satz, Beträge, Rundung und Vorzeichen (aus extraction-schema.ts).
 */

/**
 * Vorzeichen anwenden, ohne −0 zu erzeugen: `-1 * 0` ergibt in JavaScript −0, und −0 verhält sich in Vergleichen
 * und Prüfungen anders als 0.
 */
export const mitVorzeichen = (cents: Cents, sign: number): Cents => (cents === 0 ? 0 : sign * Math.abs(cents));

/**
 * Liest die Betragszeilen der Antwort: Beträge, Rundung und das Vorzeichen jeder Zeile (#2485). Fehlt `vorzeichen`
 * (ältere Antworten), gilt das Vorzeichen des Belegkopfs; `ohneVorzeichen` zählt die gelesenen Zeilen ohne Feld, damit
 * `toFields` den Rückfall melden kann. Eine Zeile ohne lesbaren oder unterstützten Steuersatz wird ein Hinweis statt eines
 * Betrags (#2805); sie steht in `ohneSatz`, denn was der Hinweis rät, hängt an der Steuerbehandlung (`satzFehltHinweis`). `gesamt` ist
 * dann die Summe aller Zeilen mit ihr, falls der Beleg kein Gesamt nennt; sonst null.
 */
export function betraegeLesen(
  extraction: Extraction,
  betrag: (cents: Cents) => string,
  warnings: string[],
): { amounts: ExtractedFields["amounts"]; ohneVorzeichen: number; ohneSatz: ZeileOhneSatz[]; gesamt: Cents | null } {
  // Vorzeichen für den Belegkopf (Zahlungsrichtung, Gesamtbetrag); die Beträge tragen ihr eigenes (#2485)
  const belegSign = extraction.istGutschrift ? -1 : 1;
  // let: gezählt neben den Zeilen, die flatMap zurückgibt
  let ohneVorzeichen = 0;
  const ohneSatz: ZeileOhneSatz[] = [];
  const amounts = extraction.betraege.flatMap((row) => {
    const net = decimalToCentsGerundet(row.netto);
    const tax = decimalToCentsGerundet(row.steuer);
    // Fehlt das Vorzeichen (ältere Antworten oder null), gilt der Belegkopf für alle Zeilen wie bisher
    const zeilenSign = row.vorzeichen == null ? belegSign : row.vorzeichen === "minus" ? -1 : 1;
    const taxRate = satzAusText(row.steuersatz);
    if (taxRate === null) {
      const brutto = net && tax ? mitVorzeichen(net.cents, zeilenSign) + mitVorzeichen(tax.cents, zeilenSign) : null;
      ohneSatz.push({ steuersatz: row.steuersatz, net: net?.cents ?? null, tax: tax?.cents ?? null, brutto });
      return [];
    }
    const satz = satzText(taxRate);
    if (net === null || tax === null) {
      warnings.push(`Betrag zu ${satz} nicht lesbar`);
      return [];
    }
    if (net.gerundet || tax.gerundet) {
      warnings.push(`Betrag zu ${satz} mit mehr als zwei Nachkommastellen: netto ${betrag(net.cents)}, Steuer ${betrag(tax.cents)}, gerundet`);
    }
    if (row.vorzeichen == null) ohneVorzeichen += 1;
    // Ein gedrucktes Minus geht in `mitVorzeichen` verloren (Math.abs); die Richtungsprüfung könnte es dann nicht mehr
    // sehen, weil das Vorzeichen vorher normalisiert wurde. Aus einer als Gutschrift gelesenen Zeile würde still eine
    // Leistung. Deshalb hier melden, solange das gedruckte Vorzeichen noch da ist (#2485).
    if (row.vorzeichen == null && (net.cents < 0 || tax.cents < 0)) {
      warnings.push(`Betrag zu ${satz} steht mit Minus, aber ohne vorzeichen: gebucht wird nach der Richtung des Belegs`);
    }
    // Ein gedrucktes Minus neben `vorzeichen: plus` widerspricht sich. Gebucht würde es positiv, weil das Feld gilt —
    // die Zeile stünde damit gegen den Beleg, und niemand sähe es. Der umgekehrte Fall (positiv gedruckt, Feld minus)
    // ist der Normalfall auf einer Gutschrift und bleibt ohne Hinweis.
    if (row.vorzeichen === "plus" && (net.cents < 0 || tax.cents < 0)) {
      warnings.push(`Betrag zu ${satz} steht mit Minus, trägt aber vorzeichen: plus`);
    }
    return [
      {
        taxRate,
        net: mitVorzeichen(net.cents, zeilenSign),
        tax: mitVorzeichen(tax.cents, zeilenSign),
      },
    ];
  });
  // Ohne Zeile mit fehlendem Satz oder mit einem unleserlichen Betrag gibt es nichts zu rechnen
  const alleLesbar = ohneSatz.every((zeile) => zeile.brutto !== null) && amounts.length + ohneSatz.length === extraction.betraege.length;
  const gesamt =
    ohneSatz.length > 0 && alleLesbar
      ? amounts.reduce<Cents>((summe, a) => summe + a.net + a.tax, 0) + ohneSatz.reduce<Cents>((summe, zeile) => summe + (zeile.brutto ?? 0), 0)
      : null;
  return { amounts, ohneVorzeichen, ohneSatz, gesamt };
}

/**
 * Welches Vorzeichen eine Betragszeile trägt, gilt auch für ihre Belegzeilen (#1975): sonst passten die Zeilen
 * nicht mehr zur Summe, und die Gegenprobe (extraction-positionen.ts) würde eine richtige Auslesung verwerfen. Das gilt je
 * Steuersatz, nicht je Belegzeile: stehen in einem Satz eine Leistung und ein Abzug (Rabatt, Gutschrift), trägt der Saldo
 * das Vorzeichen, und die Gegenprobe verwirft die Belegzeilen; die Beträge selbst sind richtig.
 */
export function vorzeichenJeSatz(amounts: ExtractedFields["amounts"], warnings: string[]): ReadonlyMap<BasisPoints, number> {
  const jeSatz = new Map<BasisPoints, number>();
  for (const a of amounts) {
    // Zwei Betragszeilen desselben Satzes kann das Formular nicht speichern („Jeder Steuersatz nur einmal"), und hier
    // gewinnt still die letzte. Wer beides liefert, meint meist zwei Zeilen; das gehört an die Antwort zurück.
    if (jeSatz.has(a.taxRate)) {
      warnings.push(`Steuersatz ${satzText(a.taxRate)} steht zweimal in den Beträgen: bitte in einer Zeile zusammenfassen`);
    }
    jeSatz.set(a.taxRate, a.net < 0 || a.tax < 0 ? -1 : 1);
  }
  return jeSatz;
}
