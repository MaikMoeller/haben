import type { CashBookReport, CashBookReportEntry } from "@haben/core";
import { execFileSync, spawnSync } from "node:child_process";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { buildCashBookPdf, cashBookPdfData } from "./cash-book.ts";
import { lesbar } from "./test-pdf.ts";

/* Kassenbuch als PDF (#3363). Alle Daten sind erfunden. */

const entry = (e: Partial<CashBookReportEntry>): CashBookReportEntry => ({
  number: 1,
  date: "2026-03-02",
  recordedOn: "2026-03-02",
  label: "Beleg",
  text: "Briefmarken",
  reference: "",
  amount: 0,
  balance: 0,
  contraAccounts: [],
  taxes: [],
  taxNote: "",
  evidence: null,
  reversed: false,
  partner: "",
  ...e,
});

const report: CashBookReport = {
  firma: "Nordlicht Software GmbH",
  kontenrahmen: "SKR03",
  zeitraum: { von: "2026-03-01", bis: "2026-03-31" },
  stand: "2026-04-03",
  opening: 25_000,
  closing: 139_500,
  entries: [
    entry({
      number: 4,
      label: "Bareinnahme Rechnung",
      text: "Rechnung 2026-007",
      reference: "2026-007",
      amount: 119_000,
      balance: 144_000,
      contraAccounts: ["1400"],
      taxes: [{ rate: 1900, tax: 19_000 }],
    }),
    entry({
      number: 5,
      recordedOn: "2026-04-01",
      reference: "B-17",
      amount: -4_500,
      balance: 139_500,
      reversed: true,
      taxes: [
        { rate: 1900, tax: -380 },
        { rate: 550, tax: -70 },
      ],
    }),
  ],
};

describe("Kassenbuch als PDF (#3363)", () => {
  it("Kopf: Anfangsbestand plus Einnahmen minus Ausgaben ergibt den Endbestand", () => {
    expect(cashBookPdfData(report).figures).toEqual([
      { label: "Anfangsbestand 01.03.2026", value: "250,00" },
      { label: "Einnahmen", value: "1.190,00" },
      { label: "Ausgaben", value: "45,00" },
      { label: "Endbestand 31.03.2026", value: "1.395,00" },
    ]);
  });

  it("Zeilen: Einnahme und Ausgabe in eigener Spalte, Steuer je Satz, Storniertes erkennbar", () => {
    const { rows } = cashBookPdfData(report);
    expect(rows[0]).toMatchObject({
      number: "4",
      date: "02.03.2026",
      reference: "2026-007",
      contraAccounts: ["1400"],
      taxes: ["19 %: 190,00"],
      income: "1.190,00",
      expense: "",
      balance: "1.440,00",
    });
    expect(rows[1]).toMatchObject({
      date: "02.03.2026",
      recordedOn: "01.04.2026",
      text: ["Briefmarken", "storniert"],
      taxes: ["19 %: -3,80", "5,5 %: -0,70"],
      income: "",
      expense: "45,00",
    });
  });

  it("nennt ohne Nummer, ob in Haben ein Beleg liegt; die Nummer geht vor (#3377)", () => {
    const reference = (e: Partial<CashBookReportEntry>) => cashBookPdfData({ ...report, entries: [entry(e)] }).rows[0]!.reference;
    expect(reference({ evidence: true })).toBe("Beleg in Haben");
    expect(reference({ evidence: false })).toBe("kein Beleg in Haben");
    expect(reference({ evidence: null })).toBe("");
    expect(reference({ evidence: true, reference: "B-17" })).toBe("B-17");
  });

  it("nennt das Konto der Kasse nach dem Kontenrahmen", () => {
    expect(cashBookPdfData(report).account).toBe("Kassenkonto 1000 (SKR03)");
    expect(cashBookPdfData({ ...report, kontenrahmen: "SKR04" }).account).toBe("Kassenkonto 1600 (SKR04)");
  });

  it("gebuchter Text mit Emoji oder sehr lange Belegnummer verhindert das PDF nicht", () => {
    const special = { ...report, entries: [entry({ text: "Weihnachtsmarkt 🎄", reference: "X".repeat(100), amount: 100, balance: 100 })] };
    const [row] = cashBookPdfData(special).rows;
    expect(row).toMatchObject({ text: ["Weihnachtsmarkt □"] });
    expect(Buffer.from(buildCashBookPdf(special).slice(0, 5)).toString()).toBe("%PDF-");
  });

  // pdftotext aus poppler-utils liest die Wörter mit ihrer Lage
  it.skipIf(spawnSync("pdftotext", ["-v"]).status !== 0)("breite Belegnummer bleibt in ihrer Spalte, eine übliche am Stück", () => {
    const words = (reference: string) => {
      const pdf = buildCashBookPdf({ ...report, entries: [entry({ reference, contraAccounts: ["4930"], amount: 100, balance: 100 })] });
      const xml = execFileSync("pdftotext", ["-bbox", "-", "-"], { input: pdf, encoding: "utf8" });
      return [...xml.matchAll(/xMin="([\d.]+)".*?xMax="([\d.]+)".*?>(.*?)<\/word>/g)].map(([, from, to, text]) => ({
        from: Number(from),
        to: Number(to),
        text: text!,
      }));
    };
    const reference = "MWM2026MWM00000001";
    const wide = words(reference);
    const account = wide.find((w) => w.text === "4930")!;
    const parts = wide.filter((w) => w.text.length > 2 && w.text !== "2026" && reference.includes(w.text));
    expect(parts.map((w) => w.text).join("")).toBe(reference);
    for (const part of parts) expect(part.to).toBeLessThan(account.from);
    expect(words("RE-2026-000123").map((w) => w.text)).toContain("RE-2026-000123");
  });

  it("nennt einen Zeitraum vorläufig, solange er nicht zu Ende ist, auch am letzten Tag", () => {
    expect(cashBookPdfData(report).preliminary).toBeNull();
    expect(cashBookPdfData({ ...report, stand: "2026-03-31" }).preliminary).toContain("Stand 31.03.2026");
  });

  it("quer auf A4 mit Titel als Überschrift; viele Zeilen laufen auf weitere Seiten", async () => {
    const pdf = buildCashBookPdf({ ...report, entries: Array.from({ length: 80 }, (_, i) => entry({ number: i + 1, amount: 100, balance: 100 * (i + 1) })) });
    const doc = await PDFDocument.load(pdf);
    const { width, height } = doc.getPage(0).getSize();
    expect([Math.round(width), Math.round(height)]).toEqual([842, 595]);
    expect(doc.getPageCount()).toBeGreaterThan(1);
    expect(await lesbar(pdf)).toMatchObject({ h1: ["Kassenbuch März 2026"], fenstertitel: true });
  });

  it("ohne Bewegung: unveränderter Bestand und ein Satz statt Zeilen", () => {
    const empty = { ...report, closing: report.opening, entries: [] };
    expect(cashBookPdfData(empty)).toMatchObject({ rows: [], byLabel: [], empty: "Keine Bewegungen im Zeitraum." });
    expect(Buffer.from(buildCashBookPdf(empty).slice(0, 5)).toString()).toBe("%PDF-");
  });
});
