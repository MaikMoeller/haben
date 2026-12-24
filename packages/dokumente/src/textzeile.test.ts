import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EINGEBAUTE_LAYOUTS, type InvoiceLineInput, layoutVorlagen, wertErlaubt } from "@haben/core";
import { describe, expect, it } from "vitest";
import { layoutBeispiele } from "./layout-beispiele.ts";
import { confirmationPdfData, deliveryNotePdfData } from "./order.ts";
import { pdfData, renderInvoicePdf } from "./pdf.ts";
import { type QuoteDocument, quotePdfData } from "./quote.ts";
import { sampleBuyer, sampleDocument, sampleSeller } from "./samples.ts";
import { type SheetData, sheetText } from "./sheet-text.ts";
import type { InvoiceDocument, InvoiceFormat } from "./types.ts";
import { compileWith, getCompiler, PACKAGE_DIR } from "./typst-compiler.ts";
import { buildEInvoice } from "./xml.ts";

// Textzeile zwischen den Positionen (#1210): Text nach einer Position, ohne Nummer, Menge und Preis. Eine Position nach
// EN 16931 braucht Menge, Preis und Steuersatz (BR-22, BR-26, BR-CO-04); im XML steht der Text deshalb als Hinweis (BT-22).

const hasPoppler = spawnSync("pdftotext", ["-v"]).status === 0;

const positionen: InvoiceLineInput[] = [
  { description: "Wartung", quantity: 1000, unit: "Psch.", unitPrice: 8_000, taxRate: 1900 },
  { description: "Batterien", quantity: 4000, unit: "Stk.", unitPrice: 500, taxRate: 1900 },
  { description: "Anfahrt", quantity: 1000, unit: "Psch.", unitPrice: 3_000, taxRate: 1900 },
];
const TEXT = "Prüfung im *Keller* erst nach Räumung";

/** Textzeile nach der zweiten Position, dazu die Angaben aus `mehr` je Position */
function mitText(doc: InvoiceDocument, mehr: Partial<InvoiceDocument["lines"][number]>[] = []): InvoiceDocument {
  return { ...doc, lines: doc.lines.map((line, i) => ({ ...line, ...(i === 1 ? { textAfter: TEXT } : {}), ...mehr[i] })) };
}
const rechnung = (mehr: Parameters<typeof sampleDocument>[0] = {}) => sampleDocument({ lines: positionen, ...mehr });
const angebot = (): QuoteDocument => {
  const { lines, totals } = mitText(rechnung());
  return { number: "AN-2026-007", issueDate: "2026-09-01", validUntil: "2026-10-01", seller: sampleSeller, buyer: sampleBuyer, lines, totals };
};
const ohneAuszeichnung = "Prüfung im Keller erst nach Räumung";

function pdfText(pdf: Uint8Array): string {
  const dir = mkdtempSync(join(tmpdir(), "haben-textzeile-"));
  try {
    writeFileSync(join(dir, "beleg.pdf"), pdf);
    return execFileSync("pdftotext", ["-layout", join(dir, "beleg.pdf"), "-"], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("Daten für die Vorlage", () => {
  it("tragen den Text an der Position davor, mit Auszeichnungen und in Absätzen", () => {
    const lines = pdfData(mitText(rechnung())).lines;
    expect(lines.map((line) => line.textAfter)).toEqual([undefined, TEXT, undefined]);
    expect(lines[1]!.textAfterFormatted?.map((run) => run.text).join("")).toBe(ohneAuszeichnung);
    expect(lines[1]!.textAfterBlocks).toHaveLength(1);
  });

  it("zählen und nummerieren die Positionen wie ohne den Text", () => {
    const mit = pdfData(mitText(rechnung()));
    const ohne = pdfData(rechnung());
    expect(mit.totals).toEqual(ohne.totals);
    expect(mit.lines.map((line) => line.pos)).toEqual(["1", "2", "3"]);
  });

  it("bleiben ohne Text, wie sie waren", () => {
    const doc = rechnung();
    expect(pdfData({ ...doc, lines: doc.lines.map((line) => ({ ...line, textAfter: "  " })) })).toEqual(pdfData(doc));
  });

  it("tragen den Text auch in Angebot, Auftragsbestätigung und Lieferschein", () => {
    const lieferschein = deliveryNotePdfData({
      reference: { kind: "rechnung", number: "2026-034", issueDate: "2026-10-02" },
      deliveryDate: "2026-10-01",
      date: "2026-10-01",
      seller: sampleSeller,
      buyer: sampleBuyer,
      lines: mitText(rechnung()).lines,
    });
    for (const daten of [quotePdfData(angebot()), confirmationPdfData(angebot(), "2026-09-05"), lieferschein]) {
      expect(daten.lines.map((line) => line.textAfter)).toEqual([undefined, TEXT, undefined]);
    }
  });
});

describe("Text für Screenreader", () => {
  it("nennt die Textzeile nach ihrer Position und vor der Zwischensumme", () => {
    const daten = pdfData(mitText(rechnung(), [{}, { subtotalAfter: true }])) as unknown as SheetData;
    const zeilen = sheetText(daten).find((part) => part.part === "positionen")!.lines;
    expect(zeilen.map((zeile) => zeile.split(/[ :]/)[0])).toEqual(["1", "2", "Prüfung", "Zwischensumme", "3"]);
    expect(zeilen[2]).toBe(ohneAuszeichnung);
  });
});

describe("E-Rechnung", () => {
  const formate = ["zugferd", "xrechnung-cii", "xrechnung-ubl"] as InvoiceFormat[];
  const hinweise = async (doc: InvoiceDocument) => {
    const { xml } = await buildEInvoice(doc);
    const tag = doc.format === "xrechnung-ubl" ? "cbc:Note" : "ram:Content";
    return [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, "g"))].map((treffer) => treffer[1]);
  };

  it.each(formate)("nennt den Text als Hinweis (BT-22) nach dem Kopftext, mit der Nummer der Position davor (%s)", async (format) => {
    const texte = await hinweise(mitText(rechnung({ format, intro: "Danke für den Auftrag.", note: "Bis bald." })));
    const stelle = texte.indexOf(`Nach Pos. 2: ${ohneAuszeichnung}`);
    expect(stelle).toBe(texte.indexOf("Danke für den Auftrag.") + 1);
    expect(texte.indexOf("Bis bald.")).toBeGreaterThan(stelle);
  });

  it.each(formate)("bleibt bis auf den Hinweis gleich (%s)", async (format) => {
    const ohne = (await buildEInvoice(rechnung({ format }))).xml;
    const mit = (await buildEInvoice(mitText(rechnung({ format })))).xml;
    const ohneHinweis =
      format === "xrechnung-ubl"
        ? mit.replace(/\s*<cbc:Note>Nach Pos\.[^<]*<\/cbc:Note>/, "")
        : mit.replace(/\s*<ram:IncludedNote>\s*<ram:Content>Nach Pos\.[^<]*<\/ram:Content>\s*<\/ram:IncludedNote>/, "");
    expect(mit).not.toBe(ohne);
    expect(ohneHinweis).toBe(ohne);
  });

  it("steht vor dem Aufbewahrungshinweis, wie auf dem Blatt über den Summen", async () => {
    const texte = await hinweise({ ...mitText(rechnung()), propertyRetention: true });
    const stelle = texte.indexOf(`Nach Pos. 2: ${ohneAuszeichnung}`);
    expect(stelle).toBe(0);
    expect(texte[1]).toMatch(/aufzubewahren|aufbewahren/);
  });

  it("nennt in einer Pauschale deren Nummer: Die Position selbst steht nicht einzeln im XML", async () => {
    const texte = await hinweise(mitText(rechnung(), [{ hidePrice: true }, { hidePrice: true }]));
    expect(texte).toContain(`Nach Pos. 1: ${ohneAuszeichnung}`);
  });

  it("nennt gegliedert die Nummer der Gruppe", async () => {
    const doc = mitText(rechnung(), [{ heading: "Geräte" }]);
    expect(await hinweise({ ...doc, groupedNumbering: true })).toContain(`Nach Pos. 1.2: ${ohneAuszeichnung}`);
  });

  it("steht auf Englisch mit „After item“", async () => {
    expect(await hinweise({ ...mitText(rechnung()), language: "en" })).toContain(`After item 2: ${ohneAuszeichnung}`);
  });
});

describe.skipIf(!hasPoppler)("Auf dem Blatt", () => {
  it("steht der Text zwischen seiner Position und der nächsten, vor der Zwischensumme", () => {
    const text = pdfText(renderInvoicePdf(mitText(rechnung(), [{}, { subtotalAfter: true }])));
    const stellen = ["Batterien", ohneAuszeichnung, "Zwischensumme", "Anfahrt"].map((wort) => text.indexOf(wort));
    expect(stellen).not.toContain(-1);
    expect(stellen).toEqual([...stellen].sort((a, b) => a - b));
  });

  // Jede Vorlage, die eine Kombination der Optionen wählen kann, einmal (wie in positionen-gliedern.test.ts)
  const vorlagen = new Map<string, Record<string, string>>();
  for (const layout of EINGEBAUTE_LAYOUTS) {
    const kombinationen = layout.optionen.reduce<Record<string, string>[]>(
      (bisher, option) => bisher.flatMap((wahl) => option.werte.filter((wert) => wertErlaubt(wert, wahl)).map((wert) => ({ ...wahl, [option.id]: wert.id }))),
      [{}],
    );
    for (const optionen of kombinationen) {
      const { beleg } = layoutVorlagen(layout, optionen);
      if (!vorlagen.has(beleg)) vorlagen.set(beleg, optionen);
    }
  }

  it.each([...vorlagen])("zeigt %s die Textzeile vor der Zwischensumme", (vorlage, optionen) => {
    const daten = layoutBeispiele().find((b) => b.name === "Rechnung mit Überschriften, Zwischensumme und Paketpreis")!.data as { look: object };
    const mitOptionen = { ...daten, look: { ...daten.look, options: optionen } };
    const text = pdfText(compileWith(getCompiler(), join(PACKAGE_DIR, "templates", vorlage), mitOptionen, "2026-10-02", "Probe"));
    // Nach der Textzeile die Zwischensumme, dann die nächste Überschrift
    const stellen = ["Abrechnung nach Aufwand", "Zwischensumme", "Zusätzlich"].map((wort) => text.indexOf(wort));
    expect(stellen).not.toContain(-1);
    expect(stellen).toEqual([...stellen].sort((a, b) => a - b));
    expect(text).not.toMatch(/\*Aufwand\*/);
  });
});
