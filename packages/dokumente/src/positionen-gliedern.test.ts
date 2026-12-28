import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseEInvoiceXml } from "@speicherstadt/einvoice/read";
import { EINGEBAUTE_LAYOUTS, type InvoiceLineInput, layoutVorlagen, wertErlaubt } from "@haben/core";
import { describe, expect, it } from "vitest";
import { texts } from "./i18n.ts";
import { BEISPIEL_DATEIEN, BEISPIEL_PNG, layoutBeispiele } from "./layout-beispiele.ts";
import { confirmationPdfData, deliveryNotePdfData } from "./order.ts";
import { pdfData, renderInvoicePdf } from "./pdf.ts";
import { type QuoteDocument, quotePdfData } from "./quote.ts";
import { sampleBuyer, sampleDocument, sampleSeller } from "./samples.ts";
import { compileWith, createCompiler, getCompiler, PACKAGE_DIR } from "./typst-compiler.ts";
import { type SheetData, sheetText } from "./sheet-text.ts";
import { templateInputs } from "./vorlage-eingaben.ts";
import type { InvoiceDocument, InvoiceFormat } from "./types.ts";
import { buildEInvoice } from "./xml.ts";

// Überschrift, Zwischensumme und ausgeblendeter Preis je Position (#2084). Einzelpreise sind keine Pflichtangabe:
// § 14 Abs. 4 Satz 1 UStG verlangt Menge und Art (Nr. 5) und das nach Steuersätzen aufgeschlüsselte Entgelt (Nr. 7),
// ebenso Abschnitt 14.5 Abs. 15 und 18 UStAE. In der E-Rechnung braucht jede Position Preis und Betrag (BT-146, BT-131):
// Dort bündelt eine Pauschale die Positionen ohne Preis (paketpositionen.ts).

const hasPoppler = spawnSync("pdftotext", ["-v"]).status === 0;
/** Betrag, wie ihn das Blatt schreibt (mit geschütztem Leerzeichen vor dem Euro) */
const geld = (cents: number) => texts("de").money(cents);

/** Paket aus drei Positionen ohne Preis, die zweite mit 10 % Rabatt, dazu eine Zusatzleistung mit Preis */
const paket: (InvoiceLineInput & { discount?: { kind: "prozent"; value: number } })[] = [
  { description: "Konzept", quantity: 1000, unit: "Psch.", unitPrice: 80_000, taxRate: 1900 },
  { description: "Gestaltung", quantity: 1000, unit: "Psch.", unitPrice: 120_000, taxRate: 1900, discount: { kind: "prozent", value: 1000 } },
  { description: "Umsetzung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 },
  { description: "Schulung", quantity: 5000, unit: "Std.", unitPrice: 9_000, taxRate: 1900 },
];

/** Überschrift über der ersten und der vierten Position, Preise der ersten drei ausgeblendet, Zwischensumme nach der dritten */
function gegliedert<T extends { lines: InvoiceDocument["lines"] }>(doc: T): T {
  return {
    ...doc,
    lines: doc.lines.map((line, i) => ({
      ...line,
      ...(i === 0 ? { heading: "Paket Website" } : {}),
      ...(i === 3 ? { heading: "Zusätzlich" } : {}),
      ...(i < 3 ? { hidePrice: true } : {}),
      ...(i === 2 ? { subtotalAfter: true } : {}),
    })),
  };
}

const rechnung = (priceMode: "netto" | "brutto" = "netto") => sampleDocument({ lines: paket, priceMode });

function pdfText(pdf: Uint8Array): string {
  const dir = mkdtempSync(join(tmpdir(), "haben-gliedern-"));
  try {
    writeFileSync(join(dir, "beleg.pdf"), pdf);
    return execFileSync("pdftotext", ["-layout", join(dir, "beleg.pdf"), "-"], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("Preis ausblenden", () => {
  it("lässt Einzelpreis, Betrag und Rabatt leer, Menge und Steuersatz bleiben", () => {
    const lines = pdfData(gegliedert(rechnung())).lines;
    for (const line of lines.slice(0, 3)) {
      expect(line.unitPrice).toBe("");
      expect(line.net).toBe("");
      expect(line.discount).toBeNull();
      expect(line.rate).toBe("19 %");
    }
    expect(lines[0]!.quantity).toBe("1 Psch.");
    expect(lines[3]).toMatchObject({ unitPrice: geld(9_000), net: geld(45_000) });
  });

  it("ändert die Summen nicht", () => {
    expect(pdfData(gegliedert(rechnung())).totals).toEqual(pdfData(rechnung()).totals);
  });
});

describe("Überschrift", () => {
  it("steht an der Position, über der sie gesetzt wird", () => {
    const lines = pdfData(gegliedert(rechnung())).lines;
    expect(lines.map((l) => l.heading)).toEqual(["Paket Website", undefined, undefined, "Zusätzlich"]);
  });

  it("zählt nur mit Text", () => {
    const doc = rechnung();
    const leer = { ...doc, lines: doc.lines.map((line) => ({ ...line, heading: "   " })) };
    expect(pdfData(leer).lines.every((l) => !("heading" in l))).toBe(true);
  });
});

describe("Zwischensumme", () => {
  it("summiert die Beträge seit der ersten Position, auch die ausgeblendeten, nach Positionsrabatt", () => {
    // 800,00 + 1.200,00 − 10 % + 1.000,00
    expect(pdfData(gegliedert(rechnung())).lines[2]!.subtotal).toEqual({ label: "Zwischensumme", value: geld(288_000) });
  });

  it("beginnt nach einer Zwischensumme von vorn", () => {
    const doc = gegliedert(rechnung());
    const zwei = { ...doc, lines: doc.lines.map((line, i) => (i === 3 ? { ...line, subtotalAfter: true } : line)) };
    expect(pdfData(zwei).lines.map((l) => l.subtotal?.value)).toEqual([undefined, undefined, geld(288_000), geld(45_000)]);
  });

  it("nimmt bei Bruttopreisen die Bruttobeträge der Spalte, nicht das Netto", () => {
    expect(pdfData(gegliedert(rechnung("brutto"))).lines[2]!.subtotal?.value).toBe(geld(288_000));
  });

  it("zählt im Angebot und in der Auftragsbestätigung keine optionalen und alternativen Positionen", () => {
    const doc = gegliedert(rechnung());
    const angebot: QuoteDocument = {
      number: "AN-2026-007",
      issueDate: "2026-09-01",
      validUntil: "2026-10-01",
      seller: sampleSeller,
      buyer: sampleBuyer,
      lines: doc.lines.map((line, i) => (i === 1 ? { ...line, kind: "optional" as const } : i === 2 ? { ...line, kind: "alternative" as const } : line)),
      totals: doc.totals,
    };
    // Nur die erste Position zählt: 800,00
    expect(quotePdfData(angebot).lines[2]!.subtotal?.value).toBe(geld(80_000));
    expect(confirmationPdfData(angebot, "2026-09-05").lines[2]!.subtotal?.value).toBe(geld(80_000));
  });

  it("steht auf Englisch als „Subtotal“", () => {
    expect(pdfData({ ...gegliedert(rechnung()), language: "en" }).lines[2]!.subtotal?.label).toBe("Subtotal");
  });
});

describe("Lieferschein", () => {
  it("zeigt die Überschrift, aber keine Zwischensumme", () => {
    const note = deliveryNotePdfData({
      reference: { kind: "rechnung", number: "2026-034", issueDate: "2026-10-02" },
      deliveryDate: "2026-10-01",
      date: "2026-10-01",
      seller: sampleSeller,
      buyer: sampleBuyer,
      lines: gegliedert(rechnung()).lines,
    });
    expect(note.lines.map((l) => l.heading)).toEqual(["Paket Website", undefined, undefined, "Zusätzlich"]);
    expect(note.lines.some((l) => "subtotal" in l)).toBe(false);
  });
});

describe("Ohne die Angaben", () => {
  it("bleiben die Daten für die Vorlage, wie sie waren", () => {
    const doc = rechnung();
    const aus = { ...doc, lines: doc.lines.map((line) => ({ ...line, heading: "", hidePrice: false, subtotalAfter: false })) };
    expect(pdfData(aus)).toEqual(pdfData(doc));
  });
});

describe("E-Rechnung", () => {
  const formate = ["zugferd", "xrechnung-cii", "xrechnung-ubl"] as InvoiceFormat[];

  it.each(formate)("bündelt die Positionen ohne Preis zu einer Pauschale; Summen und Steuern bleiben (%s)", async (format) => {
    const doc = sampleDocument({ lines: paket, format });
    const { lines: gebuendelt, ...summen } = parseEInvoiceXml((await buildEInvoice(gegliedert(doc))).xml);
    const { lines: einzeln, ...summenEinzeln } = parseEInvoiceXml((await buildEInvoice(doc)).xml);
    expect(gebuendelt).toEqual([{ description: "Paket Website", quantity: 1000, unitCode: "LS", net: 288_000, taxRate: 1900 }, einzeln[3]]);
    expect(summen).toEqual(summenEinzeln);
  });

  it.each(formate)("nennt keinen ausgeblendeten Preis, aber jede Position mit Menge (%s)", async (format) => {
    const { xml } = await buildEInvoice(gegliedert(sampleDocument({ lines: paket, format })));
    // Einzelpreise 800, 1.200 und 1.000 €, Rabatt 120 €, Betrag nach Rabatt 1.080 €
    expect(xml).not.toMatch(/>(800|1200|1000|120|1080)\.00</);
    expect(xml).toContain(["1 Psch. Konzept", "1 Psch. Gestaltung", "1 Psch. Umsetzung"].join("\n"));
  });
});

describe("Text für Screenreader", () => {
  it("nennt Überschrift und Zwischensumme an ihrer Stelle und keinen ausgeblendeten Preis", () => {
    const positionen = sheetText(pdfData(gegliedert(rechnung())) as unknown as SheetData).find((p) => p.part === "positionen")!.lines;
    expect(positionen.slice(0, 2)).toEqual(["Paket Website", "1 Konzept 1 Psch. 19 %"]);
    const zwischensumme = `Zwischensumme: ${geld(288_000)}`;
    expect(positionen).toContain(zwischensumme);
    expect(positionen.indexOf("Zusätzlich")).toBeGreaterThan(positionen.indexOf(zwischensumme));
  });
});

describe.skipIf(!hasPoppler)("Auf dem Blatt", () => {
  it("zeigt Überschriften und Zwischensumme, aber keinen ausgeblendeten Preis", () => {
    const text = pdfText(renderInvoicePdf(gegliedert(rechnung())));
    expect(text).toContain("Paket Website");
    expect(text).toContain("Zusätzlich");
    expect(text).toMatch(/Zwischensumme[^\S\n]+2\.880,00\s€/);
    expect(text).not.toMatch(/800,00\s€/);
    expect(text).toMatch(/450,00\s€/);
  });

  it("gibt es als Beispiel für eigene Layouts", () => {
    const beispiel = layoutBeispiele().find((b) => b.name === "Rechnung mit Überschriften, Zwischensumme und Paketpreis");
    const lines = (beispiel?.data as { lines: { heading?: string; subtotal?: object; net: string }[] } | undefined)?.lines ?? [];
    expect(lines.some((l) => l.heading)).toBe(true);
    expect(lines.some((l) => l.subtotal)).toBe(true);
    expect(lines.some((l) => l.net === "")).toBe(true);
  });
});

describe.skipIf(!hasPoppler)("Eingebaute Layouts", () => {
  // Jede Vorlage, die eine Kombination der Optionen wählen kann, einmal (wie in layout-pflicht.test.ts aufgezählt)
  const vorlagen = new Map<string, Record<string, string>>();
  for (const layout of EINGEBAUTE_LAYOUTS) {
    let kombinationen: Record<string, string>[] = [{}];
    for (const option of layout.optionen) {
      kombinationen = kombinationen.flatMap((bisher) =>
        option.werte.filter((wert) => wertErlaubt(wert, bisher)).map((wert) => ({ ...bisher, [option.id]: wert.id })),
      );
    }
    for (const optionen of kombinationen) {
      const beleg = layoutVorlagen(layout, optionen).beleg;
      if (!vorlagen.has(beleg)) vorlagen.set(beleg, optionen);
    }
  }
  const beispiel = layoutBeispiele().find((b) => b.name === "Rechnung mit Überschriften, Zwischensumme und Paketpreis")!;

  it.each([...vorlagen].map(([vorlage, optionen]) => [vorlage, optionen] as const))("%s zeigt Überschriften und Zwischensumme", (vorlage, optionen) => {
    const daten = beispiel.data as { look: object };
    const pdf = compileWith(
      getCompiler(),
      join(PACKAGE_DIR, "templates", vorlage),
      { ...daten, look: { ...daten.look, options: optionen } },
      "2026-10-02",
      "Probe",
    );
    const text = pdfText(pdf);
    expect(text).toMatch(/Paket/i);
    expect(text).toMatch(/Zusätzlich/i);
    expect(text).toMatch(/Zwischensumme[^\S\n]+14\.440,00\s€/);
    expect(text).not.toMatch(/9\s?5,00\s€/);
  });
});

describe.skipIf(!hasPoppler)("Eigenes Layout nach Feldvertrag v1", () => {
  it("zeigt einen ausgeblendeten Preis nicht, ohne Änderung an der Vorlage", () => {
    const beispiel = layoutBeispiele().find((b) => b.name === "Rechnung mit Überschriften, Zwischensumme und Paketpreis")!;
    // Eingefrorene Vorlage wie in layout-kompatibel.test.ts: gesetzt nur aus ihrem Ordner
    const vorlage = join(PACKAGE_DIR, "templates", "kompatibel", "v1", "rechnung.typ");
    const typst = createCompiler(dirname(vorlage));
    const dateien = BEISPIEL_DATEIEN.map((datei) => join(dirname(vorlage), datei));
    for (const datei of dateien) typst.mapShadow(datei, Buffer.from(BEISPIEL_PNG));
    try {
      const text = pdfText(compileWith(typst, vorlage, beispiel.data, "2026-10-02", "Probe"));
      // Softwareentwicklung, 152 Std. zu 95,00 €, ausgeblendet; die Reisekosten mit Preis
      expect(text).toContain("Softwareentwicklung September");
      expect(text).not.toMatch(/95,00\s€/);
      expect(text).not.toMatch(/14\.440,00\s€/);
      expect(text).toMatch(/189,90\s€/);
    } finally {
      for (const datei of dateien) typst.unmapShadow(datei);
    }
  });
  it("zeigt gegliederte Nummern ohne Änderung an der Vorlage (#2259)", () => {
    // Paket Website: 1.1 bis 1.3 mit Zwischensumme, Zusätzlich: 2.1; die eingefrorene Vorlage druckt keine Überschriften
    const data = templateInputs(pdfData({ ...gegliedert(rechnung()), groupedNumbering: true }), {});
    const vorlage = join(PACKAGE_DIR, "templates", "kompatibel", "v1", "rechnung.typ");
    const text = pdfText(compileWith(createCompiler(dirname(vorlage)), vorlage, data, "2026-10-02", "Probe"));
    expect(text).toMatch(/1\.1\s+Konzept/);
    expect(text).toMatch(/1\.3\s+Umsetzung/);
    expect(text).toMatch(/2\.1\s+Schulung/);
  });
});
