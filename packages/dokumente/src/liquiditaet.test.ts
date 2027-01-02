import { execFileSync, spawnSync } from "node:child_process";
import {
  HORIZONTE,
  liquiditaetKopf,
  mitVorzeichen,
  rueckblickKopf,
  vorschauKennzahlen,
  liquiditaetsVorschau,
  type LiquiditaetExport,
  type LiquiditaetsPosten,
  type RueckblickExport,
} from "@haben/core";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { buildLiquiditaetPdf, buildRueckblickPdf, liquiditaetPdfData, rueckblickPdfData } from "./liquiditaet.ts";
import { lesbar } from "./test-pdf.ts";

/* Liquidität als PDF (#2539): quer auf A4, Kopf, Kennzahlen, Tabellen der Seite und Hinweise. Alle Daten sind erfunden. */

const posten = (extra: Partial<LiquiditaetsPosten> = {}): LiquiditaetsPosten => ({
  datum: "2026-12-01",
  richtung: "ein",
  betrag: 3000_00,
  text: "RE-2026-0012 · Muster GmbH",
  quelle: { art: "rechnung", id: "r1" },
  sicherheit: "erwartet",
  ...extra,
});

const vorschau = liquiditaetsVorschau({
  heute: "2026-11-20",
  horizont: "13w",
  start: 1000_00,
  posten: [posten(), posten({ datum: "2026-12-10", richtung: "aus", betrag: 1500_00, text: "Miete" })],
});

const vorschauExport: LiquiditaetExport = {
  firma: "Mustermann IT",
  stand: "2026-11-20",
  horizont: "13w",
  bis: "2027-02-18",
  annahmen: { ueberfaellige: true, skonto: false, zahlungsverhalten: true },
  szenarioText: "Nordwerk, Zahlung 30 Tage später.",
  kennzahlen: vorschauKennzahlen(vorschau, null, { kontenAnzahl: 1, ruecklage: 0 }),
  raster: "woche",
  zeitraeume: vorschau.zeitraeume.map((z) => ({
    text: "20.11.–22.11.",
    anfang: z.anfang,
    eingaenge: z.eingaenge,
    ausgaenge: -z.ausgaenge,
    ende: z.ende,
    endeOhneSzenario: z.ende,
    tiefpunkt: z.tiefpunkt.stand,
    tiefpunktDatum: z.tiefpunkt.datum,
  })),
  gesamt: {
    anfang: vorschau.start,
    eingaenge: vorschau.eingaenge,
    ausgaenge: -vorschau.ausgaenge,
    ende: vorschau.ende,
    endeOhneSzenario: vorschau.ende,
    tiefpunkt: vorschau.tiefpunkt.stand,
    tiefpunktDatum: vorschau.tiefpunkt.datum,
  },
  posten: vorschau.zeitraeume.flatMap((z) =>
    z.posten.map((p) => ({
      datum: p.datum,
      text: p.text,
      quelle: "Rechnung",
      sicherheit: "erwartet",
      betrag: p.richtung === "ein" ? p.betrag : -p.betrag,
    })),
  ),
  hinweise: ["2 Umsätze sind noch nicht zugeordnet."],
};

const ohnePoppler = spawnSync("pdftotext", ["-v"]).status !== 0;

/** Jedes Wort des PDFs mit seiner Lage in Punkt */
const woerter = (pdf: Uint8Array) =>
  [
    ...execFileSync("pdftotext", ["-bbox", "-", "-"], { input: pdf, encoding: "utf8" }).matchAll(
      /xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)"[^>]*>([^<]*)</g,
    ),
  ].map(([, links, oben, rechts, text]) => ({ links: Number(links), oben: Number(oben), rechts: Number(rechts), text: text! }));

const rueckblickExport: RueckblickExport = {
  firma: "Mustermann IT",
  stand: "2026-12-30",
  aufnahme: "2026-12-09",
  konten: ["Geschäftskonto"],
  raster: "woche",
  bis: "2027-03-09",
  leer: null,
  kennzahlen: [
    { label: "Vorhergesagt", wert: 25021_20, detail: "für den 29.12.2026" },
    { label: "Tatsächlich", wert: 10489_60, detail: "am 29.12.2026" },
    { label: "Abweichung", wert: -14531_60, detail: "Kontostand niedriger als vorhergesagt" },
  ],
  gruende: {
    bis: "2026-12-27",
    text: "Größte Abweichung: Rechnungen. Der Kontostand liegt dadurch 14.577,50 € niedriger als vorhergesagt.",
    fussnote: "Gezählt sind nur ganze Wochen. Zu ihrer Gruppe zählt eine Zahlung, sobald sie im Bankabgleich zugeordnet ist.",
    zeilen: [
      { label: "Startstand", erwartet: 10489_60, tatsaechlich: 10000_00, abweichung: -489_60, hint: "Stand vor der Aufnahme nachträglich geändert" },
      { label: "Rechnungen", erwartet: 14577_50, tatsaechlich: 0, abweichung: -14577_50 },
    ],
    abweichung: -15067_10,
  },
  zeitraeume: [
    { text: "09.12.–13.12.", stichtagText: null, erwartet: 21342_40, tatsaechlich: 10000_00, abweichung: -11342_40 },
    { text: "14.12.–20.12.", stichtagText: "Stand 29.12.", erwartet: 25067_10, tatsaechlich: null, abweichung: null },
  ],
  hinweise: ["Der Vergleich reicht bis 29.12.2026."],
};

describe("Liquiditätsvorschau als PDF", () => {
  it("Kopf und Kennzahlen wie auf der Seite, mit Szenario im Kopf", () => {
    const data = liquiditaetPdfData(vorschauExport);
    expect(data.kopf).toEqual(liquiditaetKopf(vorschauExport));
    expect(data.kopf.find((k) => k.label === "Szenario")?.wert).toBe("Nordwerk, Zahlung 30 Tage später.");
    expect(data.kennzahlen.map((k) => k.label)).toEqual(["Kontostand heute", "Tiefpunkt", "Am Ende", "Rücklage"]);
    expect(data.kennzahlen[0]?.wert).toBe("1.000,00 €");
    expect(data.title).toBe(`Liquiditätsvorschau ${HORIZONTE["13w"].label}`);
    expect(data.docTitle).toContain("Mustermann IT");
  });

  it("Verlauf mit Gesamt-Zeile und Posten mit Datum, Quelle, Sicherheit und Betrag", () => {
    const data = liquiditaetPdfData(vorschauExport);
    const [verlauf, postenAbschnitt] = data.abschnitte;
    expect(verlauf?.titel).toBe("Verlauf im Szenario");
    expect(verlauf?.tabelle?.spalten).toEqual(["Woche", "Anfang", "Eingänge", "Ausgänge", "Ende", "Tiefster Stand", "Ende ohne Szenario"]);
    expect(verlauf?.tabelle?.fuss?.[0]).toBe("Gesamt");
    expect(verlauf?.tabelle?.zeilen[0]?.zellen[0]).toBe("20.11.–22.11.");
    expect(postenAbschnitt?.titel).toBe("Posten");
    expect(postenAbschnitt?.tabelle?.spalten).toEqual(["Datum", "Posten", "Quelle", "Sicherheit", "Betrag"]);
    expect(postenAbschnitt?.tabelle?.zeilen[0]?.zellen).toEqual(["01.12.2026", "RE-2026-0012 · Muster GmbH", "Rechnung", "erwartet", "3.000,00 €"]);
    expect(data.hinweise).toEqual(["2 Umsätze sind noch nicht zugeordnet."]);
  });

  it("ohne Szenario ohne dessen Spalten und mit ‚Verlauf‘ als Titel", () => {
    const data = liquiditaetPdfData({ ...vorschauExport, szenarioText: null });
    expect(data.abschnitte[0]?.titel).toBe("Verlauf");
    expect(data.abschnitte[0]?.tabelle?.spalten).not.toContain("Ende ohne Szenario");
    expect(data.kopf.find((k) => k.label === "Szenario")?.wert).toBe("keins");
  });

  it("quer auf A4, Titel und Untertitel als eine Überschrift H1", async () => {
    const pdf = await buildLiquiditaetPdf(vorschauExport);
    const doc = await PDFDocument.load(pdf);
    const groesse = doc.getPage(0).getSize();
    expect([Math.round(groesse.width), Math.round(groesse.height)]).toEqual([842, 595]);
    const data = liquiditaetPdfData(vorschauExport);
    const { h1, fenstertitel } = await lesbar(pdf);
    expect(fenstertitel).toBe(true);
    expect(h1.map((text) => text.replace(/\s+/g, " "))).toEqual([`${data.title} ${data.untertitel}`]);
  });

  it.skipIf(ohnePoppler)("nennt je Kachel erst das Datum des Werts, dann den Wert im Szenario", async () => {
    const mit = { wert: 1_00, detail: "am 24.12.2026" };
    const kennzahlen = [{ label: "Tiefpunkt", wert: 2_00, detail: "am 23.12.2026", szenario: mit }];
    const pdf = await buildLiquiditaetPdf({ ...vorschauExport, kennzahlen });
    const text = execFileSync("pdftotext", ["-raw", "-", "-"], { input: pdf, encoding: "utf8" });
    expect(text.indexOf("am 23.12.2026")).toBeGreaterThan(-1);
    expect(text.indexOf("am 23.12.2026")).toBeLessThan(text.indexOf("Im Szenario 1,00"));
  });

  it.skipIf(ohnePoppler)("passt mit 13 Wochen, Annahmen und Szenario samt Gesamt-Zeile auf die erste Seite", async () => {
    const szenarioText = "Alle Kunden, Zahlung 30 Tage später. Ein Eingang über 1.725,50 € kommt dadurch erst nach dem 18.02.2027 und fehlt im Stand am Ende.";
    const kennzahlen = vorschauKennzahlen(vorschau, vorschau, { kontenAnzahl: 1, ruecklage: 0 });
    expect(vorschauExport.zeitraeume).toHaveLength(14);
    const pdf = await buildLiquiditaetPdf({ ...vorschauExport, szenarioText, kennzahlen });
    const text = execFileSync("pdftotext", ["-l", "1", "-", "-"], { input: pdf, encoding: "utf8" });
    expect(text).toMatch(/^Gesamt$/m);
  });

  it.skipIf(ohnePoppler)("bricht ein langes Wort im Posten in seiner Spalte um", async () => {
    const lang = { ...vorschauExport.posten[0]!, text: "X".repeat(300), quelle: "Dauerbeleg" };
    const alle = woerter(await buildLiquiditaetPdf({ ...vorschauExport, posten: [lang] }));
    const quelle = alle.find((w) => w.text === "Dauerbeleg")!;
    const teile = alle.filter((w) => /^X+$/.test(w.text));
    expect(teile.map((w) => w.text).join("")).toBe(lang.text);
    expect(Math.max(...teile.map((w) => w.rechts))).toBeLessThan(quelle.links);
  });

  it.skipIf(ohnePoppler)("bricht ein langes Wort im Kopf vor der nächsten Angabe um", async () => {
    const alle = woerter(await buildLiquiditaetPdf({ ...vorschauExport, firma: "X".repeat(150) }));
    const horizont = alle.find((w) => w.text === "Horizont")!;
    const teile = alle.filter((w) => /^X+$/.test(w.text));
    expect(teile.map((w) => w.text).join("")).toBe("X".repeat(150));
    expect(Math.max(...teile.map((w) => w.rechts))).toBeLessThan(horizont.links);
  });
});

describe("Rückblick als PDF", () => {
  it("Kopf mit Aufnahme, Konten und Raster, Gründe und Vergleich mit ‚noch nicht bekannt‘", () => {
    const data = rueckblickPdfData(rueckblickExport);
    expect(data.kopf).toEqual(rueckblickKopf(rueckblickExport));
    expect(data.kennzahlen.map((k) => k.wert)).toEqual(["25.021,20 €", "10.489,60 €", "-14.531,60 €"]);
    const [gruende, vergleich] = data.abschnitte;
    expect(gruende?.titel).toBe("Woher die Abweichung bis 27.12.2026 kommt");
    expect(gruende?.texte).toEqual([rueckblickExport.gruende!.text, rueckblickExport.gruende!.fussnote]);
    expect(gruende?.tabelle?.zeilen[0]?.zellen[0]).toEqual(["Startstand", "Stand vor der Aufnahme nachträglich geändert"]);
    expect(gruende?.tabelle?.zeilen[1]?.zellen[3]).toBe(mitVorzeichen(-14577_50));
    expect(gruende?.tabelle?.fuss?.[3]).toBe(mitVorzeichen(-15067_10));
    expect(vergleich?.titel).toBe("Vergleich je Woche");
    expect(vergleich?.tabelle?.zeilen[1]?.zellen).toEqual([["14.12.–20.12.", "Stand 29.12."], "25.067,10 €", "noch nicht bekannt", "–"]);
    expect(data.hinweise).toEqual(["Der Vergleich reicht bis 29.12.2026."]);
  });

  it("im leeren Zustand mit ‚Noch nichts zu vergleichen‘ und den Absätzen der Seite", () => {
    const data = rueckblickPdfData({
      ...rueckblickExport,
      aufnahme: null,
      konten: [],
      bis: null,
      leer: { titel: "Noch nichts zu vergleichen", absaetze: ["Erster Absatz.", "Zweiter Absatz."] },
      kennzahlen: null,
      gruende: null,
      zeitraeume: [],
      hinweise: [],
    });
    expect(data.abschnitte).toHaveLength(1);
    expect(data.abschnitte[0]?.titel).toBe("Noch nichts zu vergleichen");
    expect(data.abschnitte[0]?.texte).toEqual(["Erster Absatz.", "Zweiter Absatz."]);
    expect(data.abschnitte[0]?.tabelle).toBeNull();
    expect(data.kennzahlen).toEqual([]);
  });

  it("quer auf A4 mit dem Titel der Aufnahme", async () => {
    const pdf = await buildRueckblickPdf(rueckblickExport);
    const doc = await PDFDocument.load(pdf);
    const groesse = doc.getPage(0).getSize();
    expect([Math.round(groesse.width), Math.round(groesse.height)]).toEqual([842, 595]);
    const { h1 } = await lesbar(pdf);
    expect(h1.map((text) => text.replace(/\s+/g, " "))).toEqual(["Rückblick 09.12.2026 Vergleich je Woche"]);
  });

  it.skipIf(ohnePoppler)("stellt die Beträge auf die Höhe der Gruppe, nicht ihres Zusatzes", async () => {
    const alle = woerter(await buildRueckblickPdf(rueckblickExport));
    const gruppe = alle.find((w) => w.text === "Startstand")!;
    const betrag = alle.find((w) => w.text === "-489,60")!;
    expect(Math.abs(betrag.oben - gruppe.oben)).toBeLessThan(1);
  });
});
