import {
  BWA_ANTEIL,
  BWA_ERKLAERUNG,
  BWA_TITEL,
  bwaAbweichungText,
  bwaAnteilText,
  bwaExportZeilen,
  bwaHinweise,
  bwaKopf,
  bwaSpalten,
  bwaZeitraumText,
  formatDecimal,
  type BwaExport,
  type BwaNachweisPosten,
} from "@haben/core";
import { formatDate } from "./format.ts";
import { renderBlattPdf } from "./pdf.ts";

/*
 * BWA als PDF/A-3b (#1635), quer auf A4: Kopf mit den Angaben aus bwaKopf, Kennzahlen, die Tabelle wie auf der Seite, ab einer
 * neuen Seite der Kontennachweis und am Ende die Hinweise. Inhalt und Texte kommen aus @haben/core (bwa-export.ts); hier wird
 * nur formatiert, templates/bwa.typ setzt.
 */

const betrag = (cents: number) => formatDecimal(cents);

const nachweisZeile = (p: BwaNachweisPosten, davon = false) => [
  p.konto ?? "",
  davon ? `davon ${p.bezeichnung}` : p.bezeichnung,
  p.vermerk ?? "",
  betrag(p.betrag),
];

/** Druckfertige Texte für templates/bwa.typ */
export function bwaPdfData(e: BwaExport) {
  const s = bwaSpalten(e);
  const titel = `BWA ${bwaZeitraumText(e.zeitraum)}`;
  return {
    docTitle: e.firma ? `${titel} ${e.firma}` : titel,
    author: e.firma,
    title: titel,
    untertitel: BWA_TITEL[e.form],
    kopf: bwaKopf(e),
    erklaerung: [BWA_ERKLAERUNG[e.form], `Anteil: ${BWA_ANTEIL[e.form]}. Beträge in Euro.`],
    hinweise: bwaHinweise(e),
    kennzahlen: e.kennzahlen.zeitraum.map((k) => {
      const vgl = e.kennzahlen.vergleich?.find((v) => v.key === k.key);
      return {
        label: k.label,
        wert: bwaAnteilText(k.wert),
        vergleich: s.vergleich ? `${s.vergleich}: ${bwaAnteilText(vgl?.wert ?? null)}` : null,
        erklaerung: k.erklaerung,
      };
    }),
    spalten: [
      "Position",
      s.zeitraum,
      "Anteil",
      ...(s.vergleich ? [s.vergleich, "Abweichung", "in %"] : []),
      s.kumuliert,
      ...(s.vergleichKumuliert ? [s.vergleichKumuliert] : []),
    ],
    zeilen: bwaExportZeilen(e).map((z) => ({
      art: z.art,
      zellen: [
        z.label,
        betrag(z.betrag),
        bwaAnteilText(z.anteil),
        ...(s.vergleich ? [betrag(z.vergleich ?? 0), betrag(z.abweichung?.betrag ?? 0), bwaAbweichungText(z.abweichung?.prozent ?? null)] : []),
        betrag(z.kumuliert),
        ...(s.vergleichKumuliert ? [betrag(z.vergleichKumuliert ?? 0)] : []),
      ],
    })),
    nachweisTitel: `Kontennachweis ${bwaZeitraumText(e.zeitraum)}`,
    nachweisSpalten: ["Konto", "Bezeichnung", "Vermerk", "Betrag"],
    nachweis: e.nachweis.map((z) => ({
      label: z.label,
      summe: betrag(z.posten.reduce((sum, p) => sum + p.betrag, 0)),
      posten: [...z.posten.map((p) => nachweisZeile(p)), ...z.davon.map((p) => nachweisZeile(p, true))],
    })),
    nachweisLeer: e.nachweis.length === 0 ? "Keine Beträge im Zeitraum." : null,
    erstellt: `Erstellt am ${formatDate(e.stand)}`,
  };
}

export function buildBwaPdf(e: BwaExport): Uint8Array {
  return renderBlattPdf("bwa.typ", bwaPdfData(e), e.stand, "BWA", {});
}
