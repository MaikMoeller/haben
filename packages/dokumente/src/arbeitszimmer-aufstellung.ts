import { join } from "node:path";
import { type ArbeitszimmerAufstellung, formatHundredths } from "@haben/core";
import { formatDate } from "./format.ts";
import { compileWith, getCompiler, PACKAGE_DIR } from "./typst-compiler.ts";

/*
 * Jahresaufstellung des häuslichen Arbeitszimmers als PDF/A-3b (#2934). Die Zahlen und Texte kommen fertig aus
 * `arbeitszimmerAufstellung` in @haben/core; hier wird nur formatiert, templates/arbeitszimmer-aufstellung.typ setzt. Die
 * Vorlage rechnet nichts: Jede Summe auf dem Blatt ist die Summe, die die reine Funktion geliefert hat.
 */

/** Quadratmeter mit zwei Nachkommastellen: 14.77 → „14,77“; die Kernfunktion liefert Meter, keine Tausendstel */
const qm = (meter: number) => formatHundredths(Math.round(meter * 100));

/** Fläche einer Zeile in Worten, ohne Fläche ein Strich */
const flaecheText = (z: ArbeitszimmerAufstellung["zeitraeume"][number]["zeilen"][number]): string =>
  z.flaeche ? `${qm(z.flaeche.arbeitszimmer)} von ${qm(z.flaeche.wohnung)} qm` : "–";

/** Betrieblicher Anteil der Zeile in Prozent; ohne Fläche gibt es keinen */
const prozentText = (z: ArbeitszimmerAufstellung["zeitraeume"][number]["zeilen"][number]): string | null =>
  z.flaeche ? `${formatHundredths(z.flaeche.prozent)} %` : null;

/** Druckfertige Texte für templates/arbeitszimmer-aufstellung.typ */
export function arbeitszimmerAufstellungPdfData(a: ArbeitszimmerAufstellung, firma: string, stand: string) {
  const betrag = (cents: number) => formatHundredths(cents);
  return {
    docTitle: `${a.kopf.titel} ${firma}`.trim(),
    title: a.kopf.titel,
    jahr: a.kopf.jahr,
    firma,
    unterzeile:
      "Anlage EÜR, Zeile für das häusliche Arbeitszimmer (E6003101) · Beträge in Euro · " +
      "Die USt ist die Umsatzsteuer der Position oder bei einer Abrechnung des betrieblichen Anteils am Saldo, nicht der abziehbare Teil (§ 15 Abs. 4 UStG)",
    // Der Satz, der die beiden Wege trennt, steht als Leitsatz über den Blöcken
    leitung: a.hinweise[0] ?? "",
    bloecke: a.zeitraeume.map((z) => ({
      titel: z.titel,
      zeilen: z.zeilen.map((k) => ({
        datum: formatDate(k.datum),
        beleg: k.beleg ?? "–",
        bezeichnung: k.bezeichnung,
        // Konto, Kennzahl und die Beträge der Position; die USt ist die der Position (bei einer Abrechnung des
        // betrieblichen Anteils am Saldo),
        // nicht der abziehbare Teil (#3000, #3369). Nur „USt“: ein längeres Wort bricht die Bezeichnungsspalte; was sie
        // meint, sagt die Unterzeile.
        vermerk: `${k.konto} · ${k.zeile} · ${betrag(k.netto)} € netto · ${betrag(k.steuer)} € USt`,
        flaeche: flaecheText(k),
        prozent: prozentText(k),
        betrieblich: betrag(k.betrieblich),
        privat: betrag(k.privat),
      })),
      summeBetrieblich: betrag(z.summeBetrieblich),
      summePrivat: betrag(z.summePrivat),
    })),
    leer: "Keine Aufwendungen der Kategorie Häusliches Arbeitszimmer im Jahr.",
    pauschale: a.pauschale
      ? {
          betrag: betrag(a.pauschale.betrag),
          monate: a.pauschale.monate.join(", "),
          satz: a.pauschale.satz,
        }
      : null,
    hinweise: a.hinweise.slice(1),
    erstellt: `Erstellt am ${formatDate(stand)}`,
    fussnote: "Erstellt mit Haben. Betrieblich und privat stehen so im Journal; dieses Blatt rechnet nichts nach.",
  };
}

/** Die Aufstellung als PDF/A-3b; `stand` ist das Datum, das die Fußzeile und der Zeitstempel tragen */
export function buildArbeitszimmerAufstellungPdf(a: ArbeitszimmerAufstellung, firma: string, stand: string): Uint8Array {
  return compileWith(
    getCompiler(),
    join(PACKAGE_DIR, "templates", "arbeitszimmer-aufstellung.typ"),
    arbeitszimmerAufstellungPdfData(a, firma, stand),
    stand,
    "Die Jahresaufstellung",
  );
}
