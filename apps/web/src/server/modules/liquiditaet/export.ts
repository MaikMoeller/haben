import {
  HORIZONTE,
  LIQUIDITAET_QUELLEN,
  RUECKBLICK_LEER,
  anzahlBekannterKonten,
  aufnahmeNichtGefundenText,
  datumDeutsch,
  hinweisTexte,
  liquiditaetToCsv,
  liquiditaetZeitraumText,
  mindestbestandHinweisTexte,
  ohnePlanpostenText,
  postenSicherheitText,
  rueckblickGruendeFussnote,
  rueckblickGruendeText,
  rueckblickGruendeZeilen,
  rueckblickKennzahlen,
  rueckblickToCsv,
  szenarioHinweisText,
  szenarioKundeName,
  vorschauKennzahlen,
  wirkung,
  zeitraumImDateinamen,
  type Horizont,
  type LiquiditaetExport,
  type LiquiditaetExportZeitraum,
  type Raster,
  type RueckblickExport,
  type Szenario,
  type ZeitraumStand,
  type Vorschau,
} from "@haben/core";
import { buildLiquiditaetPdf, buildRueckblickPdf, companyFilename } from "@haben/dokumente";
import { loadCompany } from "../stammdaten/index.ts";
import { liquiditaetsRueckblick } from "./rueckblick.ts";
import { liquiditaetsvorschau } from "./vorschau.ts";

/*
 * Export der Liquiditätsvorschau und des Rückblicks als CSV oder PDF (#2539): dieselben Daten wie die Seite
 * (liquiditaetsvorschau bzw. liquiditaetsRueckblick), zusammengetragen in das Datenmodell des Kerns
 * (packages/core/src/liquiditaet-export.ts), das Kopf, CSV und PDF daraus machen. Die Datei spiegelt die gezeigte
 * Ansicht: mit Szenario den Verlauf im Szenario neben dem ohne, im Rückblick die gewählte Aufnahme und das Raster.
 */

export interface VorschauExportAuswahl {
  horizont: Horizont;
  ueberfaellige?: boolean | undefined;
  skonto?: boolean | undefined;
  szenario?: Szenario | undefined;
  ohnePlanposten?: string | undefined;
}

export interface RueckblickExportAuswahl {
  /** Tag der Aufnahme; fehlt er oder gibt es sie nicht (mehr), gilt die Vorauswahl des Servers */
  aufnahme?: string | undefined;
  raster: Raster;
}

/** Eine Zeile der Verlauf-Tabelle: Ausgänge negativ wie auf der Seite. Den Stand ohne Szenario nennt die Datei immer: Eine leere Zelle sähe nach einer Lücke aus */
function zeitraumZeile(z: ZeitraumStand, raster: Raster, ohneSzenario: ZeitraumStand | undefined): LiquiditaetExportZeitraum {
  return {
    text: liquiditaetZeitraumText(z, raster),
    anfang: z.anfang,
    eingaenge: z.eingaenge,
    ausgaenge: -z.ausgaenge,
    ende: z.ende,
    tiefpunkt: z.tiefpunkt.stand,
    tiefpunktDatum: z.tiefpunkt.datum,
    endeOhneSzenario: ohneSzenario?.ende ?? null,
  };
}

/** Die Gesamt-Zeile unter der Tabelle, aus den Summen der ganzen Vorschau statt aus ihren Zeiträumen */
function gesamtZeile(v: Vorschau, endeOhneSzenario: number | null): Omit<LiquiditaetExportZeitraum, "text"> {
  return {
    anfang: v.start,
    eingaenge: v.eingaenge,
    ausgaenge: -v.ausgaenge,
    ende: v.ende,
    tiefpunkt: v.tiefpunkt.stand,
    tiefpunktDatum: v.tiefpunkt.datum,
    endeOhneSzenario,
  };
}

/** Was in CSV und PDF der Vorschau steht */
export async function liquiditaetExport(auswahl: VorschauExportAuswahl, heute: string): Promise<LiquiditaetExport> {
  const bericht = await liquiditaetsvorschau(heute, auswahl.horizont, auswahl);
  const company = await loadCompany();
  const basis = bericht.vorschau;
  const mit = bericht.szenario?.vorschau ?? null;
  // Mit Szenario zeigt die Seite „Verlauf im Szenario“ und stellt das ohne daneben; die Kennzahlen bleiben die ohne
  const gezeigt = mit ?? basis;
  const raster = HORIZONTE[basis.horizont].raster;
  const szenarioText = bericht.szenario
    ? szenarioHinweisText({
        kunde: auswahl.szenario ? { name: szenarioKundeName(bericht.kunden, auswahl.szenario.kunde), tage: auswahl.szenario.tage } : undefined,
        ohne: bericht.ohnePlanposten ? ohnePlanpostenText(bericht.planposten, bericht.ohnePlanposten) : undefined,
        bis: basis.bis,
        nachDemEnde: bericht.szenario.nachDemEnde,
      })
    : null;
  return {
    firma: company.name,
    stand: heute,
    horizont: basis.horizont,
    bis: basis.bis,
    annahmen: { ueberfaellige: auswahl.ueberfaellige ?? true, skonto: auswahl.skonto ?? false, zahlungsverhalten: bericht.zahlungsverhalten },
    szenarioText,
    kennzahlen: vorschauKennzahlen(basis, mit, {
      kontenAnzahl: anzahlBekannterKonten(bericht.konten.konten),
      ruecklage: bericht.konten.ruecklage,
    }),
    raster,
    zeitraeume: gezeigt.zeitraeume.map((z) => zeitraumZeile(z, raster, mit ? basis.zeitraeume.find((b) => b.von === z.von) : undefined)),
    gesamt: gesamtZeile(gezeigt, mit ? basis.ende : null),
    posten: gezeigt.zeitraeume.flatMap((z) =>
      z.posten.map((p) => ({
        datum: p.datum,
        text: p.text,
        quelle: LIQUIDITAET_QUELLEN[p.quelle.art],
        sicherheit: postenSicherheitText(p),
        betrag: wirkung(p),
      })),
    ),
    // Wie die Seite: der Hinweiskasten mit den Kontoständen, darunter die Warnung unter dem Mindestbestand
    hinweise: [
      ...hinweisTexte(bericht.konten.konten, bericht.hinweise),
      ...mindestbestandHinweisTexte(basis, mit, bericht.konten.bekannt ? bericht.mindestbestand : null),
    ],
  };
}

/** Was in CSV und PDF des Rückblicks steht */
export async function rueckblickExport(auswahl: RueckblickExportAuswahl, heute: string): Promise<RueckblickExport> {
  const bericht = await liquiditaetsRueckblick(heute, auswahl);
  const company = await loadCompany();
  const r = bericht.rueckblick;
  const letzter = r?.tage.at(-1);
  return {
    firma: company.name,
    stand: heute,
    aufnahme: r?.datum ?? null,
    konten: bericht.konten,
    raster: auswahl.raster,
    bis: r?.bis ?? null,
    leer: r ? null : RUECKBLICK_LEER,
    kennzahlen: r ? rueckblickKennzahlen(r) : null,
    gruende:
      r?.gruende && letzter
        ? {
            bis: r.gruende.bis,
            text: rueckblickGruendeText(r.gruende),
            fussnote: rueckblickGruendeFussnote(letzter.datum, r.gruende.bis),
            zeilen: rueckblickGruendeZeilen(r.gruende, r.start),
            abweichung: r.gruende.abweichung,
          }
        : null,
    zeitraeume:
      r?.zeitraeume.map((z) => ({
        text: liquiditaetZeitraumText(z, auswahl.raster),
        stichtagText: z.stichtag !== z.bis ? `Stand ${datumDeutsch(z.stichtag).slice(0, 6)}` : null,
        erwartet: z.erwartet,
        tatsaechlich: z.tatsaechlich,
        abweichung: z.abweichung,
      })) ?? [],
    // Wie die Seite: steht die Adresse auf einer Aufnahme, die es nicht (mehr) gibt, sagt der Hinweis, welche gilt
    hinweise: [...(auswahl.aufnahme && r && auswahl.aufnahme !== r.datum ? [aufnahmeNichtGefundenText(auswahl.aufnahme, r.datum)] : []), ...bericht.hinweise],
  };
}

export type LiquiditaetDatei = { format: "csv"; csv: string; filename: string } | { format: "pdf"; pdf: Uint8Array; filename: string };

/** Die Vorschau als Datei: „Liquiditätsvorschau-2026-12-10-bis-2027-01-06-Testfirma.csv“ (#2535) */
export async function liquiditaetExportDatei(auswahl: VorschauExportAuswahl, format: "csv" | "pdf", heute: string): Promise<LiquiditaetDatei> {
  const e = await liquiditaetExport(auswahl, heute);
  const filename = companyFilename(`Liquiditätsvorschau-${zeitraumImDateinamen({ von: e.stand, bis: e.bis })}`, e.firma, format);
  if (format === "csv") return { format, csv: liquiditaetToCsv(e), filename };
  return { format, pdf: await buildLiquiditaetPdf(e), filename };
}

/** Der Rückblick als Datei: „Liquidität-Rückblick-2026-11-16-Testfirma.pdf“, ohne Aufnahme mit dem heutigen Tag */
export async function rueckblickExportDatei(auswahl: RueckblickExportAuswahl, format: "csv" | "pdf", heute: string): Promise<LiquiditaetDatei> {
  const e = await rueckblickExport(auswahl, heute);
  const filename = companyFilename(`Liquidität-Rückblick-${e.aufnahme ?? e.stand}`, e.firma, format);
  if (format === "csv") return { format, csv: rueckblickToCsv(e), filename };
  return { format, pdf: await buildRueckblickPdf(e), filename };
}
