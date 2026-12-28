import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_OPTIONS, summenJeWaehrung } from "@haben/core";
import { describe, expect, it } from "vitest";
import { buildOffeneRechnungenPdf, type OffeneRechnung, type OffeneRechnungenDocument, offeneRechnungenPdfData } from "./offene-rechnungen.ts";
import { sampleBuyer, sampleSeller } from "./samples.ts";
import { lesbar } from "./test-pdf.ts";

const hasPoppler = spawnSync("pdftotext", ["-v"]).status === 0;

/** Text eines PDFs mit pdftotext -layout, Leerraum zusammengefasst; nur mit hasPoppler aufrufen */
function pdfText(pdf: Uint8Array): string {
  const dir = mkdtempSync(join(tmpdir(), "haben-offene-rechnungen-"));
  try {
    writeFileSync(join(dir, "uebersicht.pdf"), pdf);
    return execFileSync("pdftotext", ["-layout", join(dir, "uebersicht.pdf"), "-"], { encoding: "utf8" }).replace(/[\s\u00a0]+/g, " ");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const rechnung = (felder: Partial<OffeneRechnung> = {}): OffeneRechnung => ({
  kind: "rechnung",
  number: "2026-034",
  issueDate: "2026-09-02",
  dueDate: "2026-09-16",
  currency: "EUR",
  gross: 119_000,
  open: 119_000,
  umgerechnet: false,
  ueberfaellig: false,
  paymentMethod: "ueberweisung",
  ...felder,
});

/** Reihenfolge und Summen kommen fertig aus rechnungen/offene-rechnungen.ts */
const doc = (rechnungen: OffeneRechnung[], felder: Partial<OffeneRechnungenDocument> = {}): OffeneRechnungenDocument => ({
  date: "2026-10-16",
  language: "de",
  seller: sampleSeller,
  buyer: sampleBuyer,
  rechnungen,
  summen: summenJeWaehrung(rechnungen.map((r) => ({ waehrung: r.currency, offen: r.open }))),
  ...felder,
});

const factoring = { name: "Muster Factoring GmbH", iban: "DE02120300000000202051", accountHolder: "Muster Bank AG", notice: "Abgetreten." };
const objektkonto = { iban: "DE02120300000000202051", bic: "BYLADEM1001", bank: "Musterbank", kontoinhaber: "Muster Alt GmbH" };
/** Der Satz, der um Überweisung bittet */
const zahlsatz = (rechnungen: OffeneRechnung[], felder: Partial<OffeneRechnungenDocument> = {}) =>
  offeneRechnungenPdfData(doc(rechnungen, felder)).notes.find((n) => n.includes("überweisen"));

const glatt = (text: string) => text.replaceAll("\u00a0", " ");

describe("Übersicht offener Rechnungen (#4060)", () => {
  it("nennt je Rechnung Betrag, Beglichenes und offenen Rest und darunter die Summe", () => {
    const data = offeneRechnungenPdfData(doc([rechnung({ ueberfaellig: true, open: 69_000 }), rechnung({ number: "2026-035", dueDate: "2026-10-30" })]));
    expect(data.title).toBe("Übersicht offener Rechnungen");
    expect(data.reference).toBe("Stand 16.10.2026");
    expect(data.rows.map((r) => [r.label, r.date, r.due, r.overdue, r.gross, r.paid, r.open].map((wert) => wert && glatt(wert)))).toEqual([
      ["Rechnung 2026-034", "02.09.2026", "16.09.2026", "überfällig", "1.190,00 €", "500,00 €", "690,00 €"],
      ["Rechnung 2026-035", "02.09.2026", "30.10.2026", null, "1.190,00 €", "–", "1.190,00 €"],
    ]);
    expect(data.totals.map((t) => [t.label, glatt(t.value)])).toEqual([["Offen gesamt", "1.880,00 €"]]);
  });

  it("nennt je Währung eine Summe und sagt, wo der Rest in Fremdwährung umgerechnet ist", () => {
    const usd = rechnung({ number: "2026-040", currency: "USD", gross: 320_000, open: 160_000, umgerechnet: true });
    const data = offeneRechnungenPdfData(doc([rechnung({ number: "2026-041" }), usd]));
    expect(data.rows.map((r) => r.hints)).toEqual([[], ["Rest zum Kurs der Rechnung umgerechnet"]]);
    expect(offeneRechnungenPdfData(doc([usd], { language: "en" })).rows[0]!.hints).toEqual(["Remainder converted at the invoice exchange rate"]);
    expect(data.totals.map((t) => [t.label, glatt(t.value)])).toEqual([
      ["Offen in EUR", "1.190,00 €"],
      ["Offen in USD", "1.600,00 USD"],
    ]);
  });

  it("zieht Korrekturen und Erstattungen ab, ohne sie fällig zu nennen, und sagt, wozu sie gehören", () => {
    const data = offeneRechnungenPdfData(
      doc([
        rechnung(),
        rechnung({ kind: "korrektur", number: "2026-036", gross: -19_000, open: -19_000, zuRechnung: "2026-034" }),
        rechnung({ kind: "storno", number: "2026-037", gross: -119_000, open: -50_000, zuRechnung: "2026-030" }),
        rechnung({ number: "2026-038", gross: 10_000, open: -2_000 }),
      ]),
    );
    expect(data.rows.slice(1).map((r) => ({ ...r, gross: glatt(r.gross), paid: glatt(r.paid), open: glatt(r.open) }))).toMatchObject([
      { label: "Rechnungskorrektur 2026-036", hints: ["zu Rechnung 2026-034"], due: "–", overdue: null, paid: "–", open: "-190,00 €" },
      { label: "Stornorechnung 2026-037", hints: ["Erstattung zu Rechnung 2026-030"], due: "–", paid: "–", open: "-500,00 €" },
      { label: "Rechnung 2026-038", hints: ["Guthaben aus einer Überzahlung"], paid: "120,00 €", open: "-20,00 €" },
    ]);
    expect(glatt(data.totals[0]!.value)).toBe("480,00 €");
    // Storno einer schon erstatteten Korrektur: Den Betrag schuldet der Kunde wieder
    const wieder = rechnung({ kind: "storno", number: "2026-040", gross: 11_900, open: 11_900, zuRechnung: "2026-036" });
    expect(offeneRechnungenPdfData(doc([rechnung(), wieder])).rows[1]!.hints).toEqual(["zu 2026-036"]);
  });

  it("bittet nur um Überweisung, wo überwiesen werden soll: nicht bei Lastschrift, Bezahltem, Abtretung und Guthaben", () => {
    expect(zahlsatz([rechnung()])).toBe(
      "Bitte überweisen Sie offene Beträge, soweit bei der Rechnung nichts anderes steht, auf das Konto IBAN DE89 3704 0044 0532 0130 00 (BIC COBADEFFXXX) und geben Sie die Rechnungsnummer an.",
    );
    expect(zahlsatz([rechnung()], { seller: { ...sampleSeller, kontoinhaber: "Max Muster" } })).toContain("Kontoinhaber: Max Muster");
    const { iban: _iban, bic: _bic, ...ohneKonto } = sampleSeller;
    expect(zahlsatz([rechnung()], { seller: ohneKonto })).toBeUndefined();
    expect(zahlsatz([rechnung({ paymentMethod: "lastschrift" })])).toBeUndefined();
    expect(zahlsatz([rechnung({ paymentMethod: "bereits_bezahlt" })])).toBeUndefined();
    expect(zahlsatz([rechnung({ gross: 10_000, open: 10_000 }), rechnung({ kind: "korrektur", gross: -20_000, open: -20_000 })])).toBeUndefined();
    expect(offeneRechnungenPdfData(doc([rechnung({ paymentMethod: "lastschrift" })])).rows[0]!.hints).toEqual(["laut Rechnung per Lastschrift"]);
    expect(offeneRechnungenPdfData(doc([rechnung({ paymentMethod: "bereits_bezahlt" })])).rows[0]!.hints).toEqual(["laut Rechnung bereits bezahlt"]);
  });

  it("nennt bei nur abgetretenen Rechnungen den Zahlungsempfänger und nirgends das eigene Konto, auch nicht in der Fußzeile", () => {
    const abgetreten = offeneRechnungenPdfData(doc([rechnung({ factoring })]));
    expect(abgetreten.rows[0]!.hints).toEqual(["Zahlungsempfänger: Muster Factoring GmbH, Kontoinhaber: Muster Bank AG, IBAN DE02 1203 0000 0000 2020 51"]);
    expect(JSON.stringify(abgetreten)).not.toContain("DE89");
    expect(JSON.stringify(offeneRechnungenPdfData(doc([rechnung({ paymentMethod: "bereits_bezahlt" })])))).not.toContain("DE89");
    // Ist daneben etwas an uns zu überweisen, steht unser Konto da
    expect(offeneRechnungenPdfData(doc([rechnung({ factoring }), rechnung()])).footer.join(" ")).toContain("DE89 3704 0044 0532 0130 00");
  });

  it("nennt das Konto, das auf den Rechnungen steht, und bei mehreren je Rechnung ihres", () => {
    const eines = offeneRechnungenPdfData(doc([rechnung({ konto: objektkonto }), rechnung({ number: "2026-035", konto: objektkonto })]));
    expect(eines.notes[0]).toContain("auf das Konto IBAN DE02 1203 0000 0000 2020 51 (BIC BYLADEM1001, Kontoinhaber: Muster Alt GmbH)");
    expect(eines.rows.flatMap((r) => r.hints)).toEqual([]);
    expect(eines.footer.join(" ")).toContain("DE02 1203 0000 0000 2020 51");
    expect(JSON.stringify(eines)).not.toContain("DE89");

    const mehrere = offeneRechnungenPdfData(
      doc([rechnung({ konto: objektkonto }), rechnung({ number: "2026-035" }), rechnung({ number: "2026-036", factoring })]),
    );
    expect(mehrere.notes[0]).toBe("Bitte überweisen Sie offene Beträge auf das bei der Rechnung genannte Konto und geben Sie die Rechnungsnummer an.");
    expect(mehrere.rows.map((r) => r.hints[0])).toEqual([
      "Konto: IBAN DE02 1203 0000 0000 2020 51 (BIC BYLADEM1001, Kontoinhaber: Muster Alt GmbH)",
      "Konto: IBAN DE89 3704 0044 0532 0130 00 (BIC COBADEFFXXX)",
      expect.stringContaining("Muster Factoring GmbH"),
    ]);
    expect(mehrere.footer.join(" ")).not.toContain("IBAN");
    // Auch wenn die erste Rechnung keines nennt, weil in den Firmendaten keines steht
    const { iban: _iban, bic: _bic, ...ohneKonto } = sampleSeller;
    const nurEine = offeneRechnungenPdfData(doc([rechnung(), rechnung({ number: "2026-035", konto: objektkonto })], { seller: ohneKonto }));
    expect(nurEine.rows.map((r) => r.hints.length)).toEqual([0, 1]);
  });

  it("nennt das Konto nur an der Rechnung, wenn eine andere Währung unter dem Strich nichts schuldet", () => {
    const eur = rechnung({ gross: 10_000, open: 10_000 });
    const korrektur = rechnung({ kind: "korrektur", number: "2026-036", gross: -15_000, open: -15_000 });
    const gbp = rechnung({ number: "2026-037", currency: "GBP", gross: 10_000, open: 10_000, konto: objektkonto });
    const data = offeneRechnungenPdfData(doc([eur, korrektur, gbp]));
    expect(data.totals.map((t) => [t.label, glatt(t.value)])).toEqual([
      ["Offen in EUR", "-50,00 €"],
      ["Offen in GBP", "100,00 GBP"],
    ]);
    // Im allgemeinen Satz gälte das Konto der GBP-Rechnung auch für die offene EUR-Rechnung
    expect(data.notes[0]).toBe("Bitte überweisen Sie offene Beträge auf das bei der Rechnung genannte Konto und geben Sie die Rechnungsnummer an.");
    expect(data.rows.map((r) => r.hints)).toEqual([[], [], ["Konto: IBAN DE02 1203 0000 0000 2020 51 (BIC BYLADEM1001, Kontoinhaber: Muster Alt GmbH)"]]);
    expect(data.footer.join(" ")).not.toContain("IBAN");

    // Ohne eigenes Konto fehlt jeder Zahlungssatz, sonst verwiese er auf eines, das nirgends steht
    const { iban: _iban, bic: _bic, ...ohneKonto } = sampleSeller;
    expect(zahlsatz([eur, korrektur, rechnung({ currency: "GBP" })], { seller: ohneKonto })).toBeUndefined();
  });

  it("ist auf Englisch vollständig englisch", () => {
    const data = offeneRechnungenPdfData(doc([rechnung({ ueberfaellig: true })], { language: "en" }));
    expect(data).toMatchObject({ lang: "en", title: "Overview of open invoices", reference: "As of 16 Oct 2026" });
    expect(data.columns).toEqual(["Document", "Date", "Due", "Amount", "Settled", "Open"]);
    expect(data.rows[0]).toMatchObject({ label: "Invoice 2026-034", overdue: "overdue", gross: "€1,190.00" });
    expect(JSON.stringify([data.intro, data.notes, data.greeting, data.totals])).not.toMatch(/Bitte|offen|Grüßen/i);
  });

  it("setzt das Blatt in jedem Briefbogen barrierefrei mit Titel, auch über mehrere Seiten", async () => {
    const viele = Array.from({ length: 60 }, (_, i) => rechnung({ number: `2026-${100 + i}` }));
    const lesen = await lesbar(buildOffeneRechnungenPdf(doc(viele, { options: DEFAULT_OPTIONS })));
    expect(lesen.h1).toEqual(["Übersicht offener Rechnungen"]);
    expect(lesen.fenstertitel).toBe(true);
  });

  it.skipIf(!hasPoppler)("druckt weder Umsatzsteuer noch eine Belegnummer und sagt, dass es eine Auskunft ist", () => {
    const text = pdfText(buildOffeneRechnungenPdf(doc([rechnung({ open: 69_000 })])));
    expect(text).toContain("Rechnung 2026-034 02.09.2026 16.09.2026 1.190,00 € 500,00 € 690,00 €");
    expect(text).toContain("Offen gesamt 690,00 €");
    expect(text).toContain("Sie ersetzt keine Rechnung und ist keine Mahnung.");
    expect(text).toContain("Kundennummer K-1007");
    expect(text).not.toMatch(/Umsatzsteuer|USt \d|Netto|Rechnungsnummer 2/);
  });
});
