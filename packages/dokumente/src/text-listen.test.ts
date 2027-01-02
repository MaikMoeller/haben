import { dunningAmounts, EINGEBAUTE_LAYOUTS, parseTextBlocks, parseTextFormatting } from "@haben/core";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildDunningPdf, dunningPdfData, type DunningDocument } from "./dunning.ts";
import { buildConfirmationPdf, buildDeliveryNotePdf, confirmationPdfData, deliveryNotePdfData } from "./order.ts";
import { pdfData, renderInvoicePdf } from "./pdf.ts";
import { buildQuotePdf, quotePdfData } from "./quote.ts";
import { sampleBuyer, sampleDocument, sampleSeller } from "./samples.ts";
import type { Letterhead } from "./types.ts";
import { toEInvoiceData } from "./xml.ts";

/** Aufzählungen und nummerierte Listen in Belegtexten (#1977), an den Daten für die Vorlagen und am gesetzten PDF */

const LANG = "Druckanzeige kontrollieren, Treibmittel und Löschmittel auf Füllmenge prüfen und das Ergebnis im Prüfbuch des Objekts dokumentieren";
const DETAIL = `Arbeitsschritte:\n9. ${LANG}\n10. Prüfplakette anbringen`;
const INTRO = `Enthalten sind:\n- Sichtprüfung ${LANG}\n- Funktionsprüfung`;
const NOTE = "Bitte beachten:\n1. Zugang zum Keller\n2. Ansprechpartner vor Ort";

function listenDokument(layout?: Letterhead["layout"]) {
  const doc = sampleDocument({ intro: INTRO, note: NOTE });
  doc.lines = doc.lines.map((line, i) => (i === 0 ? { ...line, detail: DETAIL } : line));
  return layout ? { ...doc, layout } : doc;
}

const mahnung = (layout?: Letterhead["layout"]): DunningDocument => ({
  level: 2,
  date: "2026-10-16",
  dueDate: "2026-10-26",
  seller: sampleSeller,
  buyer: sampleBuyer,
  invoice: { number: "2026-034", issueDate: "2026-09-02", dueDate: "2026-09-16" },
  amounts: dunningAmounts({ open: 174_000, dueDate: "2026-09-16", date: "2026-10-16", fee: 0, flatFee: false, interestRate: 0 }),
  intro: INTRO,
  closing: NOTE,
  ...(layout ? { layout } : {}),
});

type Belegdaten = ReturnType<typeof listenDokument>;
const alsAngebot = (doc: Belegdaten) => ({ ...doc, number: "A-2026-001", validUntil: "2026-12-31" }) as unknown as Parameters<typeof quotePdfData>[0];
const alsLieferschein = (doc: Belegdaten) =>
  ({
    ...doc,
    date: "2026-11-29",
    deliveryDate: "2026-11-29",
    reference: { kind: "rechnung", number: "2026-001", issueDate: "2026-11-29" },
  }) as unknown as Parameters<typeof deliveryNotePdfData>[0];

describe("Blöcke für die Vorlagen", () => {
  it("Rechnung: Einleitung, Hinweis und Positionstext als Blöcke, die bisherigen Felder unverändert", () => {
    const data = pdfData(listenDokument());
    expect(data.introBlocks).toEqual(parseTextBlocks(INTRO));
    expect(data.noteBlocks).toEqual(parseTextBlocks(NOTE));
    expect(data.lines[0]!.detailBlocks).toEqual(parseTextBlocks(DETAIL));
    expect(data.introFormatted).toEqual(parseTextFormatting(INTRO));
    expect(data.lines[0]!.detailFormatted).toEqual(parseTextFormatting(DETAIL));
    expect(data.lines[1]!.detailBlocks).toBeNull();
  });

  it("ohne Text null wie die bisherigen Felder", () => {
    const data = pdfData(sampleDocument());
    expect(data.introBlocks).toBeNull();
    expect(data.noteBlocks).toBeNull();
  });

  it("Angebot, Auftragsbestätigung und Lieferschein", () => {
    const quote = alsAngebot(listenDokument());
    for (const data of [quotePdfData(quote), confirmationPdfData(quote, "2026-11-29")]) {
      expect(data.introBlocks).toEqual(parseTextBlocks(INTRO));
      expect(data.noteBlocks).toEqual(parseTextBlocks(NOTE));
      expect(data.lines[0]!.detailBlocks).toEqual(parseTextBlocks(DETAIL));
    }
    const lieferschein = deliveryNotePdfData(alsLieferschein(listenDokument()));
    expect(lieferschein.noteBlocks).toEqual(parseTextBlocks(NOTE));
    expect(lieferschein.lines[0]!.detailBlocks).toEqual(parseTextBlocks(DETAIL));
  });

  it("Mahnung: Einleitung und Schluss", () => {
    const data = dunningPdfData(mahnung());
    expect(data.introBlocks).toEqual(parseTextBlocks(INTRO));
    expect(data.closingBlocks).toEqual(parseTextBlocks(NOTE));
  });

  it("E-Rechnung: Text wie getippt, mit - und 1.", () => {
    const invoice = toEInvoiceData(listenDokument());
    expect(invoice["cbc:Note"]).toEqual([INTRO, NOTE]);
  });
});

type Wort = { text: string; x: number; y: number; end: number };

function worte(pdf: Uint8Array): Wort[] | null {
  const dir = mkdtempSync(join(tmpdir(), "haben-listen-"));
  try {
    writeFileSync(join(dir, "beleg.pdf"), pdf);
    const xml = execFileSync("pdftotext", ["-bbox", join(dir, "beleg.pdf"), "-"], { encoding: "utf8" });
    // Folgeseiten weiter unten, damit „danach“ auch über den Seitenwechsel gilt
    return xml.split("<page ").flatMap((seite, nummer) =>
      [...seite.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="[\d.]+">([^<]*)</g)].map((m) => ({
        x: Number(m[1]),
        y: Number(m[2]) + nummer * 10_000,
        end: Number(m[3]),
        text: m[4]!.replaceAll("&amp;", "&"),
      })),
    );
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const hatPdftotext = worte(await renderInvoicePdf(sampleDocument())) !== null;

function wort(alle: Wort[], text: string, nach?: Wort): Wort {
  const treffer = alle.find((w) => w.text === text && (!nach || w.y > nach.y + 0.5 || (Math.abs(w.y - nach.y) < 0.5 && w.x > nach.x)));
  expect(treffer, `„${text}“ nicht im PDF`).toBeDefined();
  return treffer!;
}

/**
 * Hängender Einzug: Der Punkt mit dem langen Text bricht um, die Folgezeilen beginnen unter seinem ersten Wort, nicht
 * unter dem Zeichen. erstes ist das erste Wort des Punkts, naechstes das Zeichen des folgenden Punkts.
 */
function pruefeEinzug(alle: Wort[], zeichen: Wort, erstes: Wort, naechstes: Wort) {
  expect(zeichen.end).toBeLessThan(erstes.x);
  const folge = alle.filter((w) => w.y > erstes.y + 1 && w.y < naechstes.y - 1);
  expect(folge.length, "der lange Punkt bricht nicht um").toBeGreaterThan(0);
  const anfang = Math.min(...folge.map((w) => w.x));
  expect(Math.abs(anfang - erstes.x)).toBeLessThan(0.6);
  return anfang;
}

const VORLAGEN: { name: string; layout?: Letterhead["layout"] }[] = [
  { name: "Klar Klassisch (rechnung.typ, mahnung.typ)" },
  ...EINGEBAUTE_LAYOUTS.map((layout) => ({ name: layout.name, layout: { id: layout.id } })),
];

describe.skipIf(!hatPdftotext)("Listen im PDF (#1977)", () => {
  it.each(VORLAGEN)("$name: Positionstext und Einleitung mit hängendem Einzug, Nummern rechtsbündig", async ({ layout }) => {
    const alle = worte(await renderInvoicePdf(listenDokument(layout)))!;
    // Positionstext: 9. und 10. enden an derselben Stelle, die Folgezeile steht unter dem Text
    const neun = wort(alle, "9.");
    const zehn = wort(alle, "10.", neun);
    expect(Math.abs(neun.end - zehn.end)).toBeLessThan(0.6);
    const druck = wort(alle, "Druckanzeige", neun);
    expect(Math.abs(druck.y - neun.y)).toBeLessThan(1);
    pruefeEinzug(alle, neun, druck, zehn);
    expect(Math.abs(wort(alle, "Prüfplakette", zehn).x - druck.x)).toBeLessThan(0.6);
    // Einleitung: Aufzählung mit •, die Zeichen - erscheinen nicht
    const punkt = wort(alle, "•");
    const sicht = wort(alle, "Sichtprüfung", punkt);
    const zweiter = alle.find((w) => w.text === "•" && w.y > punkt.y + 1)!;
    expect(zweiter).toBeDefined();
    pruefeEinzug(alle, punkt, sicht, zweiter);
    expect(alle.filter((w) => w.text === "-")).toEqual([]);
    // Hinweis: nummeriert
    expect(Math.abs(wort(alle, "2.", wort(alle, "1.", wort(alle, "beachten:"))).end - wort(alle, "1.", wort(alle, "beachten:")).end)).toBeLessThan(0.6);
  });

  it.each(VORLAGEN)("$name: Liste im selben Zeilenraster wie der Absatz, Leerzeilen davor und danach bleiben", async ({ layout }) => {
    const doc = { ...sampleDocument({ intro: "Erstezeile\nZweitezeile\n\n- Punkteins\n- Punktzwei\n\n\nSchlusszeile" }), ...(layout ? { layout } : {}) };
    const alle = worte(await renderInvoicePdf(doc))!;
    const y = (text: string) => wort(alle, text).y;
    const zeile = y("Zweitezeile") - y("Erstezeile");
    expect(zeile).toBeGreaterThan(5);
    expect(y("Punkteins") - y("Zweitezeile")).toBeCloseTo(2 * zeile, 0);
    expect(y("Punktzwei") - y("Punkteins")).toBeCloseTo(zeile, 0);
    expect(y("Schlusszeile") - y("Punktzwei")).toBeCloseTo(3 * zeile, 0);
  });

  it.each(VORLAGEN)("$name: eine Leerzeile zwischen zwei Listenpunkten bleibt eine Zeile hoch (#4637)", async ({ layout }) => {
    const doc = listenDokument(layout);
    doc.intro = "Erstezeile\nZweitezeile\n- Punkteins\n\n- Punktzwei";
    doc.note = "1. Nummereins\n\n2. Nummerzwei";
    doc.lines = doc.lines.map((line, i) => (i === 0 ? { ...line, detail: "- Zeicheneins\n\n1. Zifferzwei" } : line));
    const angebot = alsAngebot(doc);
    const mahntext = { ...mahnung(layout), intro: doc.intro, closing: doc.note };

    const rechnung = worte(await renderInvoicePdf(doc))!;
    const zeile = wort(rechnung, "Zweitezeile").y - wort(rechnung, "Erstezeile").y;
    expect(wort(rechnung, "Punktzwei").y - wort(rechnung, "Punkteins").y).toBeCloseTo(2 * zeile, 0);

    const belege = [
      {
        alle: rechnung,
        paare: [
          ["Zeicheneins", "Zifferzwei"],
          ["Nummereins", "Nummerzwei"],
        ],
      },
      {
        alle: worte(await buildQuotePdf(angebot))!,
        paare: [
          ["Punkteins", "Punktzwei"],
          ["Zeicheneins", "Zifferzwei"],
          ["Nummereins", "Nummerzwei"],
        ],
      },
      {
        alle: worte(await buildConfirmationPdf(angebot, "2026-11-29"))!,
        paare: [
          ["Punkteins", "Punktzwei"],
          ["Zeicheneins", "Zifferzwei"],
        ],
      },
      {
        alle: worte(await buildDeliveryNotePdf(alsLieferschein(doc)))!,
        paare: [
          ["Zeicheneins", "Zifferzwei"],
          ["Nummereins", "Nummerzwei"],
        ],
      },
      {
        alle: worte(await buildDunningPdf(mahntext))!,
        paare: [
          ["Punkteins", "Punktzwei"],
          ["Nummereins", "Nummerzwei"],
        ],
      },
    ];
    for (const { alle, paare } of belege) {
      for (const [oben, unten] of paare) expect(wort(alle, unten!).y).toBeGreaterThan(wort(alle, oben!).y + 5);
    }
  });

  it.each(VORLAGEN)("$name: Mahnung mit Liste in Einleitung und Schluss", async ({ layout }) => {
    const alle = worte(await buildDunningPdf(mahnung(layout)))!;
    const punkt = wort(alle, "•");
    const zweiter = alle.find((w) => w.text === "•" && w.y > punkt.y + 1)!;
    pruefeEinzug(alle, punkt, wort(alle, "Sichtprüfung", punkt), zweiter);
    const beachten = wort(alle, "beachten:");
    expect(Math.abs(wort(alle, "1.", beachten).end - wort(alle, "2.", beachten).end)).toBeLessThan(0.6);
    expect(alle.filter((w) => w.text === "-")).toEqual([]);
  });
});
