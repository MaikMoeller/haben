import { formatEuro } from "@haben/core";
import type { IncomingInvoice } from "@haben/dokumente";
import { describe, expect, it } from "vitest";
import { korrekturMismatch, korrekturZeilen } from "./fremdkorrektur-uebernommen-pruefung.ts";
import { hebtGanzAuf } from "./fremdstorno-pruefung.ts";

/*
 * Rechnungskorrektur aus dem Fremdsystem zu einer übernommenen Rechnung (#3108), ohne Datenbank. Beispiel aus dem Issue
 * (erfunden): Rechnung SHOP-1042 über 119,00 € (100,00 € + 19,00 € USt), Gutschrift SHOP-G-0077 über −59,50 €.
 */
const rechnung = { number: "SHOP-1042", issueDate: "2026-10-02", taxTreatment: "regulaer" as const, rates: [1900] };
const versiegelt = [{ rate: 1900, base: 10_000, tax: 1_900 }];

const xml = (over: Partial<IncomingInvoice> = {}) =>
  ({
    isCreditNote: true,
    rounding: 0,
    typeCode: "381",
    currency: "EUR",
    number: "SHOP-G-0077",
    issueDate: "2026-10-09",
    precedingInvoices: [{ number: "SHOP-1042", issueDate: "2026-10-02" }],
    taxes: [{ rate: 1900, category: "S", base: -5_000, tax: -950 }],
    gross: -5_950,
    ...over,
  }) as IncomingInvoice;

describe("Korrektur oder Storno", () => {
  it("hebt die Rechnung nur ganz auf, wenn Netto und Steuer je Satz sie genau aufheben", () => {
    expect(hebtGanzAuf(xml().taxes, versiegelt, 0)).toBe(false);
    expect(hebtGanzAuf([{ rate: 1900, base: -10_000, tax: -1_900 }], versiegelt, 0)).toBe(true);
    // Zwei Zeilen desselben Satzes zählen zusammen
    expect(
      hebtGanzAuf(
        [
          { rate: 1900, base: -6_000, tax: -1_140 },
          { rate: 1900, base: -4_000, tax: -760 },
        ],
        versiegelt,
        0,
      ),
    ).toBe(true);
  });
});

describe("Korrektur aus dem Fremdsystem prüfen", () => {
  const input = { number: "SHOP-G-0077", issueDate: "2026-10-09" };

  it("nimmt Gutschrift (381), Rechnungskorrektur (384) mit negativem Betrag und Rechnung mit negativem Betrag", () => {
    expect(korrekturMismatch(xml(), rechnung, input)).toBeNull();
    expect(korrekturMismatch(xml({ isCreditNote: false, typeCode: "384" }), rechnung, input)).toBeNull();
    expect(korrekturMismatch(xml({ isCreditNote: false, typeCode: "380" }), rechnung, input)).toBeNull();
    // Ohne Angaben prüft der Vorschlag beim Einlesen nur die Datei
    expect(korrekturMismatch(xml(), rechnung)).toBeNull();
  });

  it("lehnt Nachbelastung, fehlenden Bezug, Fremdwährung, abweichende Angaben und ältere Korrektur ab", () => {
    expect(
      korrekturMismatch(
        xml({ isCreditNote: false, typeCode: "384", gross: 5_950, taxes: [{ rate: 1900, category: "S", base: 5_000, tax: 950 }] }),
        rechnung,
        input,
      ),
    ).toMatch(/keine Gutschrift/);
    expect(korrekturMismatch(xml({ precedingInvoices: [{ number: "SHOP-1041" }] }), rechnung, input)).toMatch(/nennt die Rechnung SHOP-1042 nicht \(BT-25\)/);
    expect(korrekturMismatch(xml({ precedingInvoices: [{ number: "SHOP-1042", issueDate: "2026-10-01" }] }), rechnung, input)).toMatch(/BT-26/);
    expect(korrekturMismatch(xml({ currency: "USD" }), rechnung, input)).toMatch(/USD/);
    expect(korrekturMismatch(xml(), rechnung, { ...input, number: "SHOP-G-0078" })).toMatch(/Nummer SHOP-G-0077 statt SHOP-G-0078/);
    expect(korrekturMismatch(xml(), rechnung, { ...input, issueDate: "2026-10-10" })).toMatch(/Datum/);
    expect(korrekturMismatch(xml({ issueDate: "2026-10-01" }), rechnung, { ...input, issueDate: "2026-10-01" })).toMatch(/älter als die Rechnung SHOP-1042/);
    // Ein Satz mindert, ein anderer erhöht: eine Nachbelastung gehört in eine neue Rechnung
    expect(
      korrekturMismatch(
        xml({
          gross: -3_570,
          taxes: [
            { rate: 1900, category: "S", base: -5_000, tax: -950 },
            { rate: 700, category: "S", base: 2_000, tax: 140 },
          ],
        }),
        { ...rechnung, rates: [1900, 700] },
        input,
      ),
    ).toMatch(/erhöht einen Betrag/);
    expect(korrekturMismatch(xml({ gross: -5_951 }), rechnung, input)).toMatch(/Gesamtbetrag/);
  });

  it("lehnt einen Rundungsbetrag ab einem Euro ab (BT-114, #4610)", () => {
    expect(korrekturMismatch(xml({ rounding: -99 }), rechnung, input)).toBeNull();
    expect(korrekturMismatch(xml({ rounding: -100 }), rechnung, input)).toMatch(/BT-114/);
  });

  it("nur in Steuersätzen der Rechnung", () => {
    expect(korrekturMismatch(xml({ taxes: [{ rate: 700, category: "S", base: -5_000, tax: -350 }], gross: -5_350 }), rechnung, input)).toMatch(
      /7 %.*SHOP-1042 hat diesen Steuersatz nicht/,
    );
  });

  it("folgt der Behandlung der Rechnung und nennt bei einer anderen beide (Abschn. 19.7 Abs. 3 UStAE)", () => {
    // Rechnung nach § 19, das Fremdsystem schreibt die Korrektur nach dem Wechsel mit 19 %
    const ku = { ...rechnung, taxTreatment: "kleinunternehmer" as const, rates: [0] };
    expect(korrekturMismatch(xml(), ku, input)).toMatch(/Steuerkategorie S zu 19 % \(Inland: Regulär.*\).*Kleinunternehmer, ohne Umsatzsteuer/);
    // Rechnung mit 19 %, die Korrektur kommt nach dem Wechsel zum Kleinunternehmer mit Kategorie E
    expect(korrekturMismatch(xml({ taxes: [{ rate: 0, category: "E", base: -5_950, tax: 0 }] }), rechnung, input)).toMatch(
      /Steuerkategorie E zu 0 % .*Kleinunternehmer.*SHOP-1042 ist „Inland: Regulär/,
    );
    // Rechnung nach § 19 und Korrektur mit Kategorie E: passt
    expect(korrekturMismatch(xml({ taxes: [{ rate: 0, category: "E", base: -5_950, tax: 0 }] }), ku, input)).toBeNull();
  });
});

describe("Steuer aus dem Gesamtstand", () => {
  it("bildet die Korrektur centgenau nach, wenn die Steuer der Datei zum Gesamtstand passt", () => {
    const zeilen = korrekturZeilen(xml(), "netto", versiegelt, "SHOP-G-0077");
    expect(zeilen).toMatchObject({
      ok: true,
      priceMode: "netto",
      totals: { net: -5_000, tax: -950, gross: -5_950, taxes: [{ rate: 1900, base: -5_000, tax: -950 }] },
      lines: [{ description: "Korrektur SHOP-G-0077", quantity: 1000, unit: "Psch.", unitPrice: -5_000, taxRate: 1900, net: -5_000 }],
    });
  });

  it("rechnet die Steuer aus dem Gesamtstand, nicht für die Korrektur allein (#2079)", () => {
    // Rechnung 10,01 € netto, 1,90 € Steuer; Korrektur −5,03 €: für sich gerundet −0,96 €, aus dem Gesamtstand
    // 4,98 € netto mit 0,95 € Steuer, also −0,95 €. Eine Datei mit −0,96 € passt nicht
    const sealed = [{ rate: 1900, base: 1_001, tax: 190 }];
    const passt = xml({ taxes: [{ rate: 1900, category: "S", base: -503, tax: -95 }], gross: -598 });
    expect(korrekturZeilen(passt, "netto", sealed, "K-1")).toMatchObject({ ok: true });
    const falsch = xml({ taxes: [{ rate: 1900, category: "S", base: -503, tax: -96 }], gross: -599 });
    expect(korrekturZeilen(falsch, "netto", sealed, "K-1")).toEqual({
      ok: false,
      problem: `die Steuer passt nicht zum Gesamtstand der Rechnung: zu 19 % laut Datei ${formatEuro(-96)}, aus dem Gesamtstand ${formatEuro(-95)}`,
    });
    // Zu einer übernommenen Gutschrift (#3744) heißt auch der Gesamtstand so, bei Steuer und Netto
    expect(korrekturZeilen(falsch, "netto", sealed, "K-1", "gutschrift")).toMatchObject({
      problem: expect.stringMatching(/^die Steuer .* Gesamtstand der Gutschrift:/),
    });
  });

  it("bei Endpreisen aus dem Brutto des Gesamtstands", () => {
    const zeilen = korrekturZeilen(xml(), "brutto", versiegelt, "SHOP-G-0077");
    expect(zeilen).toMatchObject({ ok: true, priceMode: "brutto", lines: [{ unitPrice: -5_950, net: -5_000 }] });
  });

  it("mehrere Sätze: eine Position je Satz", () => {
    const sealed = [
      { rate: 1900, base: 10_000, tax: 1_900 },
      { rate: 700, base: 10_000, tax: 700 },
    ];
    const datei = xml({
      gross: -8_330,
      taxes: [
        { rate: 1900, category: "S", base: -5_000, tax: -950 },
        { rate: 700, category: "S", base: -2_000, tax: -140 },
        { rate: 700, category: "S", base: 0, tax: 0 },
      ],
    });
    const zeilen = korrekturZeilen(datei, "netto", sealed, "K-2");
    expect(zeilen.ok && zeilen.lines.map((l) => [l.description, l.taxRate, l.net])).toEqual([
      ["Korrektur K-2 (19 %)", 1900, -5_000],
      ["Korrektur K-2 (7 %)", 700, -2_000],
    ]);
  });
});
