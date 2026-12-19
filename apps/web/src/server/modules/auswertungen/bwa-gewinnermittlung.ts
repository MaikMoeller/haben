import {
  gewinnermittlungImZeitraum,
  kumuliert,
  vergleichszeitraum,
  vorjahreszeitraum,
  type Gewinnermittlungsbeginn,
  type Vergleich,
  type Zeitraum,
} from "@haben/core";
import { UserError } from "../../errors.ts";

/** Alle Spalten eines BWA-Berichts müssen mit demselben Verfahren rechnen (#418). */
export function bwaGewinnermittlung(firma: Gewinnermittlungsbeginn & { wirtschaftsjahrBeginn: number }, zeitraum: Zeitraum, vergleich: Vergleich) {
  const einstellung = { beginnMonat: firma.wirtschaftsjahrBeginn };
  const art = gewinnermittlungImZeitraum(firma, zeitraum.von, zeitraum.bis);
  if (!art) throw new UserError("Der Zeitraum enthält einen Wechsel der Gewinnermittlung. Bitte die EÜR- und Bilanzjahre getrennt auswerten.");
  const kum = kumuliert(zeitraum, einstellung);
  const vergleichsperiode = vergleichszeitraum(zeitraum, vergleich);
  const abweichend = vergleichsperiode && gewinnermittlungImZeitraum(firma, vergleichsperiode.von, vergleichsperiode.bis) !== art;
  const vgl = abweichend ? null : vergleichsperiode;
  const vergleichHinweis = abweichend
    ? "Der Vergleich entfällt, weil im Vergleichszeitraum eine andere Gewinnermittlung gilt. EÜR- und Bilanzjahre sind einzeln auswertbar."
    : null;
  const vglKum = vgl && vergleich === "vorjahr" ? kumuliert(vorjahreszeitraum(zeitraum), einstellung) : null;
  return { kapitalgesellschaft: art === "bilanz", kum, vgl, vglKum, vergleichHinweis };
}
