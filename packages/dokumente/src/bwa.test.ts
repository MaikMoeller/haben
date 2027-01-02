import type { BwaExport } from "@haben/core";
import { spawnSync } from "node:child_process";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { buildBwaPdf, bwaPdfData } from "./bwa.ts";
import { lesbar } from "./test-pdf.ts";

/* BWA als PDF (#1635): quer auf A4, Tabelle wie die Seite, Kontennachweis ab neuer Seite, Hinweise am Ende. Alle Daten sind erfunden. */

const beispiel: BwaExport = {
  form: "form01",
  firma: "Nordlicht Software GmbH",
  kontenrahmen: "SKR04",
  versteuerung: "soll",
  kleinunternehmer: "nein",
  zeitraum: { von: "2026-03-01", bis: "2026-03-31" },
  kumuliert: { von: "2026-01-01", bis: "2026-03-31" },
  vergleichArt: "vorjahr",
  vergleich: { von: "2025-03-01", bis: "2025-03-31" },
  vergleichKumuliert: { von: "2025-01-01", bis: "2025-03-31" },
  stand: "2026-04-03",
  zeilen: [
    {
      key: "umsatzerloese",
      label: "Umsatzerlöse",
      art: "zeile",
      betrag: 1_200_000,
      kumuliert: 3_000_000,
      vergleich: 1_000_000,
      vergleichKumuliert: 2_500_000,
      abweichung: { betrag: 200_000, prozent: 2_000 },
      anteil: 10_000,
    },
    {
      key: "bestandsveraenderungen",
      label: "Bestandsveränderungen",
      art: "zeile",
      betrag: 0,
      kumuliert: 0,
      vergleich: 0,
      vergleichKumuliert: 0,
      abweichung: { betrag: 0, prozent: null },
      anteil: 0,
    },
    {
      key: "gesamtleistung",
      label: "Gesamtleistung",
      art: "summe",
      betrag: 1_200_000,
      kumuliert: 3_000_000,
      vergleich: 1_000_000,
      vergleichKumuliert: 2_500_000,
      abweichung: { betrag: 200_000, prozent: 2_000 },
      anteil: 10_000,
    },
  ],
  leer: false,
  kennzahlen: {
    zeitraum: [{ key: "rohertragsquote", label: "Rohertragsquote", erklaerung: "Rohertrag in % der Gesamtleistung", wert: 8_750 }],
    vergleich: [{ key: "rohertragsquote", label: "Rohertragsquote", erklaerung: "Rohertrag in % der Gesamtleistung", wert: 9_000 }],
  },
  vergleichHinweise: [],
  unvollstaendig: [],
  afaAnteilig: true,
  nachweis: [
    {
      key: "abschreibungen",
      label: "Abschreibungen",
      posten: [{ konto: "6220", bezeichnung: "Abschreibungen auf Sachanlagen", betrag: 9_230 }],
      davon: [{ konto: null, bezeichnung: "Kamera", betrag: 5_000, vermerk: "anteilig" }],
    },
  ],
};

type PdfWort = { text: string; xMin: number; xMax: number; yMin: number; yMax: number };

/** Wortpositionen auf der ersten Seite, gemessen im gesetzten PDF statt nur im Datenmodell. */
function worteErsteSeite(pdf: Uint8Array): PdfWort[] {
  const result = spawnSync("pdftotext", ["-bbox", "-f", "1", "-l", "1", "-", "-"], { input: pdf, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  return [...result.stdout.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)</g)].map((m) => ({
    xMin: Number(m[1]),
    yMin: Number(m[2]),
    xMax: Number(m[3]),
    yMax: Number(m[4]),
    text: m[5]!,
  }));
}

describe("BWA als PDF", () => {
  it("Tabelle wie auf der Seite: leere Zeilen fehlen, Beträge in Euro, Anteil und Abweichung in Prozent", () => {
    const data = bwaPdfData(beispiel);
    expect(data.spalten).toEqual(["Position", "Mär 2026", "Anteil", "Mär 2025", "Abweichung", "in %", "Kumuliert Jan–Mär 2026", "Kumuliert Jan–Mär 2025"]);
    expect(data.zeilen).toEqual([
      { art: "zeile", zellen: ["Umsatzerlöse", "12.000,00", "100,0 %", "10.000,00", "2.000,00", "+20,0 %", "30.000,00", "25.000,00"] },
      { art: "summe", zellen: ["Gesamtleistung", "12.000,00", "100,0 %", "10.000,00", "2.000,00", "+20,0 %", "30.000,00", "25.000,00"] },
    ]);
    expect(data.kennzahlen).toEqual([
      { label: "Rohertragsquote", wert: "87,5 %", vergleich: "Mär 2025: 90,0 %", erklaerung: "Rohertrag in % der Gesamtleistung" },
    ]);
    expect(data.hinweise).toEqual(["Abschreibungen anteilig aus dem Anlagenverzeichnis; gebucht wird zum Jahresende."]);
    expect(data.kopf.find((k) => k.label === "Firma")?.wert).toBe("Nordlicht Software GmbH");
  });

  it("mit dem Plan: Richtung mit sichtbarer Bewertung und „Noch offen im Jahr“, nicht geplante Zeilen mit „–“", async () => {
    const [umsatz, bestand] = beispiel.zeilen;
    const mitPlan: BwaExport = {
      ...beispiel,
      ...{ vergleichArt: "plan", vergleich: beispiel.zeitraum, vergleichKumuliert: beispiel.kumuliert, vergleichHinweise: ["Hinweis zum Plan"] },
      zeilen: [
        { ...umsatz!, plan: { richtung: { text: "Über Plan", bewertung: "besser" }, offen: 9_000_000 } },
        { ...bestand!, betrag: 5_000, vergleich: null, vergleichKumuliert: null, abweichung: null, plan: { richtung: null, offen: null } },
      ],
    };
    const data = bwaPdfData(mitPlan);
    expect(data.spalten).toEqual([
      ...["Position", "Mär 2026", "Anteil", "Plan Mär 2026", "Abweichung", "in %", "Zum Plan"],
      ...["Kumuliert Jan–Mär 2026", "Plan kumuliert Jan–Mär 2026", "Noch offen im Jahr"],
    ]);
    expect(data.zeilen.map((z) => z.zellen)).toEqual([
      [
        "Umsatzerlöse",
        "12.000,00",
        "100,0\u00a0%",
        "10.000,00",
        "2.000,00",
        "+20,0\u00a0%",
        "Über Plan\nErgebnis besser",
        "30.000,00",
        "25.000,00",
        "90.000,00",
      ],
      ["Bestandsveränderungen", "50,00", "0,0\u00a0%", "–", "–", "–", "–", "0,00", "–", "–"],
    ]);
    expect(data.hinweise[0]).toBe("Hinweis zum Plan");
    const pdf = await buildBwaPdf(mitPlan);
    expect(pdf.length).toBeGreaterThan(1_000);
    const worte = worteErsteSeite(pdf);
    const label = worte.find((wort) => wort.text === "Umsatzerlöse");
    const zahl = worte.find((wort) => wort.text === "12.000,00");
    const ueber = worte.find((wort) => wort.text === "Über");
    const besser = worte.find((wort) => wort.text === "besser");
    expect(label).toBeDefined();
    expect(zahl).toBeDefined();
    expect(ueber).toBeDefined();
    expect(besser).toBeDefined();
    // 0,75 pt decken nur Rundung und Schriftmetrik ab; der bisherige Versatz beträgt etwa 9,6 pt.
    expect(Math.abs(label!.yMin - ueber!.yMin), "Richtungswort und Label auf der ersten Textzeile").toBeLessThanOrEqual(0.75);
    expect(Math.abs(zahl!.yMin - ueber!.yMin), "Richtungswort und Zahl auf der ersten Textzeile").toBeLessThanOrEqual(0.75);
    expect(besser!.yMin, "Bewertung unter der ersten Textzeile").toBeGreaterThan(label!.yMin + 0.75);
    expect(besser!.yMin).toBeGreaterThan(ueber!.yMin);
  });

  // Absichtlich entgegen der exportierten Zeilen: raum vor umsatzerloese.
  const planHerkunft = {
    raum: [{ herkunft: "Von Hand", bezeichnung: "", betrag: 50_000 }],
    umsatzerloese: [
      { herkunft: "Bisherige Buchungen 2025", bezeichnung: "", betrag: 700_000 },
      { herkunft: "Dauerbelege", bezeichnung: "Wartungsvertrag", betrag: 300_000 },
    ],
  };
  const mitHerkunft = {
    ...beispiel,
    vergleichArt: "plan" as const,
    vergleich: beispiel.zeitraum,
    vergleichKumuliert: beispiel.kumuliert,
    zeilen: [
      beispiel.zeilen[0]!,
      {
        ...beispiel.zeilen[1]!,
        key: "raum",
        label: "Raumkosten",
        betrag: 100_000,
        kumuliert: 200_000,
        vergleich: 80_000,
        vergleichKumuliert: 160_000,
        abweichung: { betrag: 20_000, prozent: 2_500 },
        anteil: null,
      },
    ],
    planHerkunft,
  };

  it("Planherkunft: PDF-Daten mit Zeile, Herkunft, Bezeichnung und Betrag", () => {
    expect(bwaPdfData(mitHerkunft)).toMatchObject({
      planHerkunft: [
        { zeile: "Umsatzerlöse", herkunft: "Bisherige Buchungen 2025", bezeichnung: "–", betrag: "7.000,00" },
        { zeile: "Umsatzerlöse", herkunft: "Dauerbelege", bezeichnung: "Wartungsvertrag", betrag: "3.000,00" },
        { zeile: "Raumkosten", herkunft: "Von Hand", bezeichnung: "–", betrag: "500,00" },
      ],
    });
    expect(bwaPdfData({ ...beispiel, planHerkunft })).toMatchObject({ planHerkunft: [] });
  });

  it("Planherkunft: PDF-Text mit eindeutiger Zeilen zuordnung", async () => {
    const result = spawnSync("pdftotext", ["-layout", "-", "-"], { input: await buildBwaPdf(mitHerkunft), encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    const text = result.stdout.replace(/\s+/g, " ");
    expect(text).toContain("Planherkunft");
    expect(text).toContain("Zeile Herkunft Bezeichnung Plan (EUR)");
    expect(text).toMatch(/Umsatzerlöse Bisherige Buchungen 2025 – 7\.000,00/);
    expect(text).toMatch(/Umsatzerlöse Dauerbelege Wartungsvertrag 3\.000,00/);
    expect(text).toMatch(/Raumkosten Von Hand – 500,00/);
    expect(text.indexOf("Umsatzerlöse Bisherige Buchungen 2025")).toBeLessThan(text.indexOf("Raumkosten Von Hand"));
    expect(spawnSync("pdftotext", ["-raw", "-", "-"], { input: await buildBwaPdf({ ...beispiel, planHerkunft }), encoding: "utf8" }).stdout).not.toContain(
      "Planherkunft",
    );
  });

  it("Planherkunft: ein langes Wort bricht in seiner Spalte um, statt den Betrag zu überdecken", async () => {
    const lang = "X".repeat(160);
    const worte = worteErsteSeite(
      await buildBwaPdf({
        ...mitHerkunft,
        planHerkunft: {
          raum: [{ herkunft: "Von Hand", bezeichnung: lang, betrag: 50_000 }],
          umsatzerloese: [{ herkunft: "Dauerbelege", bezeichnung: "Wartungsvertrag", betrag: 300_000 }],
        },
      }),
    );
    const ueberschrift = worte.find((wort) => wort.text === "Planherkunft");
    expect(ueberschrift).toBeDefined();
    const betrag = worte.find((wort) => wort.text === "500,00" && wort.yMin > ueberschrift!.yMin);
    expect(betrag).toBeDefined();
    const teile = worte.filter((wort) => /^X+$/.test(wort.text.replaceAll("​", "")) && wort.yMin > ueberschrift!.yMin);
    for (const wort of teile) expect(wort.xMax, `Wortteil ${wort.text} ragt in die Betragsspalte`).toBeLessThanOrEqual(betrag!.xMin);
    expect(teile.length).toBeGreaterThan(1);
    expect(teile.map((wort) => wort.text.replaceAll("​", "")).join("")).toBe(lang);
    expect(worte.filter((wort) => wort.text === "Wartungsvertrag" && wort.yMin > ueberschrift!.yMin)).toHaveLength(1);
  });

  it("Kontennachweis: Konten mit Summe der Zeile, darunter die Anlagen mit „davon“ und Vermerk", () => {
    const { nachweis, nachweisTitel } = bwaPdfData(beispiel);
    expect(nachweisTitel).toBe("Kontennachweis März 2026");
    expect(nachweis).toEqual([
      {
        label: "Abschreibungen",
        summe: "92,30",
        posten: [
          ["6220", "Abschreibungen auf Sachanlagen", "", "92,30"],
          ["", "davon Kamera", "anteilig", "50,00"],
        ],
      },
    ]);
    expect(bwaPdfData({ ...beispiel, nachweis: [] }).nachweisLeer).toBe("Keine Beträge im Zeitraum.");
  });

  it("ohne Vergleich ohne dessen Spalten und ohne Wert unter den Kennzahlen", () => {
    const data = bwaPdfData({
      ...beispiel,
      vergleichArt: "keiner",
      vergleich: null,
      vergleichKumuliert: null,
      kennzahlen: { ...beispiel.kennzahlen, vergleich: null },
    });
    expect(data.spalten).toEqual(["Position", "Mär 2026", "Anteil", "Kumuliert Jan–Mär 2026"]);
    expect(data.zeilen[0]?.zellen).toHaveLength(4);
    expect(data.kennzahlen[0]?.vergleich).toBeNull();
  });

  it("quer auf A4, der Kontennachweis ab einer neuen Seite", async () => {
    const pdf = await PDFDocument.load(await buildBwaPdf(beispiel));
    const groesse = pdf.getPage(0).getSize();
    expect([Math.round(groesse.width), Math.round(groesse.height)]).toEqual([842, 595]);
    expect(pdf.getPageCount()).toBe(2);
  });

  it("Titel und Untertitel aus einer Zeile zusammen als Überschrift H1, der Titel mit Firma im Fenster (#2399, #2497)", async () => {
    const { title, untertitel, docTitle } = bwaPdfData(beispiel);
    expect(docTitle).toBe("BWA März 2026 Nordlicht Software GmbH");
    const { h1, fenstertitel } = await lesbar(await buildBwaPdf(beispiel));
    expect(fenstertitel).toBe(true);
    expect(h1.map((text) => text.replace(/\s+/g, " "))).toEqual([`${title} ${untertitel}`]);
  });
});
