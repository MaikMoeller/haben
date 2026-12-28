import { DEFAULT_OPTIONS } from "@haben/core";
import { describe, expect, it } from "vitest";
import { buildRatenzahlungPdf, ratenzahlungFilename, type RatenzahlungDocument, ratenzahlungPdfData } from "./ratenzahlung.ts";
import { sampleBuyer, sampleSeller } from "./samples.ts";
import { lesbar } from "./test-pdf.ts";

const doc = (felder: Partial<RatenzahlungDocument> = {}): RatenzahlungDocument => ({
  date: "2026-10-16",
  language: "de",
  seller: sampleSeller,
  buyer: sampleBuyer,
  rechnung: { number: "2026-034", issueDate: "2026-09-02" },
  installments: [
    { dueDate: "2026-11-01", amount: 40_000 },
    { dueDate: "2026-12-01", amount: 40_000 },
    { dueDate: "2027-01-01", amount: 39_000 },
  ],
  ...felder,
});

const glatt = (text: string) => text.replaceAll("\u00a0", " ");

describe("Vereinbarung über Ratenzahlung (#4065)", () => {
  it("nennt jede Rate mit Termin und Betrag, die Summe und das Konto", () => {
    const data = ratenzahlungPdfData(doc());
    expect(data).toMatchObject({ title: "Vereinbarung über Ratenzahlung", reference: "zu Rechnung 2026-034" });
    expect(glatt(data.intro)).toBe(
      "zu Rechnung 2026-034 vom 02.09.2026 sind noch 1.190,00 € offen. Wir haben vereinbart, dass Sie diesen Betrag in Raten zahlen:",
    );
    expect(data.rows.map((r) => [r.label, r.due, glatt(r.amount)])).toEqual([
      ["Rate 1 von 3", "01.11.2026", "400,00 €"],
      ["Rate 2 von 3", "01.12.2026", "400,00 €"],
      ["Rate 3 von 3", "01.01.2027", "390,00 €"],
    ]);
    expect(glatt(data.total.value)).toBe("1.190,00 €");
    expect(data.notes[0]).toContain("IBAN DE89 3704 0044 0532 0130 00 (BIC COBADEFFXXX)");
    expect(data.notes[0]).toContain("Rechnungsnummer 2026-034");
    expect(JSON.stringify([data.intro, data.notes, data.rows])).not.toMatch(/Umsatzsteuer|Zinsen|sofort/);
  });

  it("lässt den Satz zum Konto ohne IBAN weg", () => {
    const { iban: _iban, bic: _bic, ...ohneKonto } = sampleSeller;
    expect(ratenzahlungPdfData(doc({ seller: ohneKonto })).notes).toEqual([
      "Rechnung 2026-034 bleibt unverändert. Dieses Schreiben ist selbst keine Rechnung.",
    ]);
  });

  it("nennt eine im Gutschriftverfahren erhaltene Gutschrift so", () => {
    const data = ratenzahlungPdfData(doc({ rechnung: { number: "G-12", issueDate: "2026-09-02", documentType: "gutschrift" } }));
    expect(data.reference).toBe("zu Gutschrift G-12");
  });

  it("ist auf Englisch vollständig englisch", () => {
    const data = ratenzahlungPdfData(doc({ language: "en" }));
    expect(data).toMatchObject({ lang: "en", title: "Instalment agreement", reference: "for Invoice 2026-034" });
    expect(data.rows[0]).toMatchObject({ label: "Instalment 1 of 3", due: "1 Nov 2026", amount: "€400.00" });
    expect(JSON.stringify([data.intro, data.columns, data.notes, data.greeting, data.total])).not.toMatch(/Rate |Rechnung|Bitte|Grüßen/);
    expect(ratenzahlungFilename({ language: "en", number: "2026-034", seller: sampleSeller })).toMatch(/^Instalment-agreement-2026-034-.*\.pdf$/);
  });

  it("setzt das Blatt barrierefrei mit Titel, auch über mehrere Seiten", async () => {
    const installments = Array.from({ length: 60 }, (_, i) => ({
      dueDate: `20${27 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}-01`,
      amount: 1_000,
    }));
    const lesen = await lesbar(buildRatenzahlungPdf(doc({ installments, options: DEFAULT_OPTIONS })));
    expect(lesen.h1).toEqual(["Vereinbarung über Ratenzahlung"]);
    expect(lesen.fenstertitel).toBe(true);
  });
});
