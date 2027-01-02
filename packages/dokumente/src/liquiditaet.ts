import {
  HORIZONTE,
  datumDeutsch,
  formatEuro,
  liquiditaetKopf,
  mitVorzeichen,
  rueckblickKopf,
  type Cents,
  type LiquiditaetExport,
  type RueckblickExport,
} from "@haben/core";
import { formatDate } from "./format.ts";
import { renderBlattPdf } from "./pdf.ts";

/*
 * Liquiditätsvorschau und Rückblick als PDF/A-3b (#2539), quer auf A4: Kopf mit den Angaben aus dem Kern, Kennzahlen, die
 * Tabellen der Seite und am Ende die Hinweise. Inhalt und Texte kommen aus @haben/core (liquiditaet-export.ts); hier wird
 * nur formatiert, templates/liquiditaet.typ setzt. Eine Zelle kann aus mehreren Zeilen bestehen (Array), etwa dem Stichtag
 * unter der Woche.
 */

type Zelle = string | string[];

interface PdfTabelle {
  spalten: string[];
  /** Ab dieser Spaltennummer stehen die Zellen rechtsbündig (Beträge) */
  rechtsAb: number;
  /** Diese Spalte nimmt den restlichen Platz ein (lange Texte) */
  breit: number;
  zeilen: { zellen: Zelle[] }[];
  fuss: Zelle[] | null;
}

interface PdfAbschnitt {
  titel: string;
  texte: string[];
  tabelle: PdfTabelle | null;
}

const euro = (cents: Cents) => formatEuro(cents);
const kurz = (iso: string) => datumDeutsch(iso).slice(0, 6);

/** Druckfertige Texte für templates/liquiditaet.typ */
export function liquiditaetPdfData(e: LiquiditaetExport) {
  const mitSzenario = e.szenarioText !== null;
  const rasterName = e.raster === "woche" ? "Woche" : "Monat";
  const titel = `Liquiditätsvorschau ${HORIZONTE[e.horizont].label}`;
  const verlaufZeile = (z: LiquiditaetExport["zeitraeume"][number] | (LiquiditaetExport["gesamt"] & { text: string })) => ({
    zellen: [
      z.text,
      euro(z.anfang),
      euro(z.eingaenge),
      euro(z.ausgaenge),
      euro(z.ende),
      `${euro(z.tiefpunkt)} am ${kurz(z.tiefpunktDatum)}`,
      ...(mitSzenario ? [z.endeOhneSzenario === null ? "" : euro(z.endeOhneSzenario)] : []),
    ] as Zelle[],
  });
  const abschnitte: PdfAbschnitt[] = [
    {
      titel: mitSzenario ? "Verlauf im Szenario" : "Verlauf",
      texte: [],
      tabelle: {
        spalten: [rasterName, "Anfang", "Eingänge", "Ausgänge", "Ende", "Tiefster Stand", ...(mitSzenario ? ["Ende ohne Szenario"] : [])],
        rechtsAb: 1,
        breit: 0,
        zeilen: e.zeitraeume.map(verlaufZeile),
        fuss: verlaufZeile({ text: "Gesamt", ...e.gesamt }).zellen,
      },
    },
    {
      titel: "Posten",
      texte: [],
      tabelle: {
        spalten: ["Datum", "Posten", "Quelle", "Sicherheit", "Betrag"],
        rechtsAb: 4,
        breit: 1,
        zeilen: e.posten.map((p) => ({ zellen: [datumDeutsch(p.datum), p.text, p.quelle, p.sicherheit, euro(p.betrag)] })),
        fuss: null,
      },
    },
  ];
  return {
    docTitle: e.firma ? `${titel} ${e.firma}` : titel,
    author: e.firma,
    title: titel,
    untertitel: `${datumDeutsch(e.stand)}–${datumDeutsch(e.bis)}`,
    kopf: liquiditaetKopf(e),
    kennzahlen: e.kennzahlen.map((k) => ({
      label: k.label,
      wert: euro(k.wert),
      detail: k.detail,
      szenario: k.szenario ? { wert: euro(k.szenario.wert), detail: k.szenario.detail } : null,
    })),
    abschnitte,
    hinweise: e.hinweise,
    erstellt: `Erstellt am ${formatDate(e.stand)}`,
  };
}

/** Druckfertige Texte für templates/liquiditaet.typ */
export function rueckblickPdfData(e: RueckblickExport) {
  const rasterName = e.raster === "woche" ? "Woche" : "Monat";
  const titel = e.aufnahme ? `Rückblick ${datumDeutsch(e.aufnahme)}` : "Rückblick";
  const betraege = (erwartet: Cents, tatsaechlich: Cents | null, abweichung: Cents | null): Zelle[] => [
    euro(erwartet),
    tatsaechlich === null ? "noch nicht bekannt" : euro(tatsaechlich),
    abweichung === null ? "–" : mitVorzeichen(abweichung),
  ];
  const abschnitte: PdfAbschnitt[] = e.leer
    ? [{ titel: e.leer.titel, texte: [...e.leer.absaetze], tabelle: null }]
    : [
        ...(e.gruende
          ? [
              {
                titel: `Woher die Abweichung bis ${datumDeutsch(e.gruende.bis)} kommt`,
                texte: [e.gruende.text, e.gruende.fussnote],
                tabelle: {
                  spalten: ["Gruppe", "Vorhergesagt", "Tatsächlich", "Abweichung"],
                  rechtsAb: 1,
                  breit: 0,
                  zeilen: e.gruende.zeilen.map((z) => ({
                    zellen: [z.hint ? [z.label, z.hint] : z.label, ...betraege(z.erwartet, z.tatsaechlich, z.abweichung)],
                  })),
                  fuss: [`Abweichung am ${datumDeutsch(e.gruende.bis)}`, "", "", mitVorzeichen(e.gruende.abweichung)],
                } satisfies PdfTabelle,
              },
            ]
          : []),
        {
          titel: e.raster === "monat" ? "Vergleich je Monat" : "Vergleich je Woche",
          texte: [`Kontostand am letzten Tag des Zeitraums, vorhergesagt am ${datumDeutsch(e.aufnahme!)}.`],
          tabelle: {
            spalten: [rasterName, "Vorhergesagt", "Tatsächlich", "Abweichung"],
            rechtsAb: 1,
            breit: 0,
            zeilen: e.zeitraeume.map((z) => ({
              zellen: [z.stichtagText ? [z.text, z.stichtagText] : z.text, ...betraege(z.erwartet, z.tatsaechlich, z.abweichung)],
            })),
            fuss: null,
          },
        },
      ];
  return {
    docTitle: e.firma ? `${titel} ${e.firma}` : titel,
    author: e.firma,
    title: titel,
    untertitel: e.raster === "monat" ? "Vergleich je Monat" : "Vergleich je Woche",
    kopf: rueckblickKopf(e),
    kennzahlen: (e.kennzahlen ?? []).map((k) => ({ label: k.label, wert: euro(k.wert), detail: k.detail, szenario: null })),
    abschnitte,
    hinweise: e.hinweise,
    erstellt: `Erstellt am ${formatDate(e.stand)}`,
  };
}

export function buildLiquiditaetPdf(e: LiquiditaetExport): Promise<Uint8Array> {
  return renderBlattPdf("liquiditaet.typ", liquiditaetPdfData(e), e.stand, "Liquiditätsvorschau", {});
}

export function buildRueckblickPdf(e: RueckblickExport): Promise<Uint8Array> {
  return renderBlattPdf("liquiditaet.typ", rueckblickPdfData(e), e.stand, "Liquidität-Rückblick", {});
}
