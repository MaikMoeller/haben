import { beforeAll, describe, expect, it } from "vitest";
import type { DocumentInput } from "./beleg-schema.ts";
import type { Document, DocumentAmount } from "./documents.ts";
import type { Belegposition } from "./positionen.ts";

/*
 * Der gespeicherte Stand als Eingabe (#439): Gespeichert wie beim Speichern in Haben (betraegeDerEingabe, euroAmounts,
 * positionenDerEingabe) und daraus wieder eine Eingabe gemacht, ergibt dieselben Positionen und Beträge je Satz, auch
 * mit einer Steuer laut Rechnung. Anders verteilte Cent hält das Speichern (positionenBehalten), geprüft an der API in
 * belege-bearbeiten.test.ts. Ohne Datenbank.
 */

describe("eingabeAusStand: ein PATCH ohne lines lässt die Kontierung, wie sie ist", () => {
  let stand: typeof import("./beleg-stand-eingabe.ts");
  let schema: typeof import("./beleg-schema.ts");
  let eingabe: typeof import("./beleg-eingabe.ts");
  let betraege: typeof import("./belegbetraege.ts");

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: process.env.DATABASE_URL ?? "postgres://localhost/haben",
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? "x".repeat(32),
      BETTER_AUTH_URL: process.env.BETTER_AUTH_URL ?? "https://haben.example.de",
      HABEN_ENCRYPTION_KEY: process.env.HABEN_ENCRYPTION_KEY ?? Buffer.alloc(32).toString("base64"),
    });
    stand = await import("./beleg-stand-eingabe.ts");
    schema = await import("./beleg-schema.ts");
    eingabe = await import("./beleg-eingabe.ts");
    betraege = await import("./belegbetraege.ts");
  });

  /** Was updateDocumentIn aus einer Beleg-Eingabe in Euro an Positionen und Beträgen je Satz schreibt */
  function speichern(input: DocumentInput) {
    const parsed = schema.documentInputSchema.parse(input);
    const amounts = betraege.euroAmounts({ ...parsed, amounts: eingabe.betraegeDerEingabe(parsed), exchangeRate: null });
    return { amounts, positionen: eingabe.positionenDerEingabe(parsed, amounts) };
  }

  /** Der gespeicherte Stand als Zeilen, wie getDocument und loadPositionen ihn lesen */
  function gespeichert(input: DocumentInput) {
    const { amounts, positionen } = speichern(input);
    const doc = {
      id: "00000000-0000-4000-8000-000000000001",
      supplierName: input.supplierName,
      supplierUstId: input.supplierUstId,
      supplierContactId: null,
      invoiceNumber: input.invoiceNumber,
      documentDate: input.documentDate,
      dueDate: input.dueDate,
      serviceFrom: null,
      serviceTo: null,
      payment: input.payment,
      paidAt: input.paidAt ?? null,
      note: input.note,
      vorsteuerAnteil: null,
      erstattetBezahltes: false,
      teilleistungen13b: false,
      averageTaxRateApplies: false,
      reverseCharge: null,
      asset: null,
      currency: "EUR",
      exchangeRate: null,
      exchangeRateDate: null,
    } as unknown as Document;
    const zeilen: DocumentAmount[] = amounts.map((a, i) => ({ ...a, id: `a${i}`, documentId: doc.id }));
    const belegpositionen: Belegposition[] = positionen.map((p, i) => ({
      ...p,
      position: i + 1,
      description: p.description ?? "",
      ownAccountId: p.ownAccountId ?? null,
      originalNet: null,
    }));
    return { doc, zeilen, belegpositionen };
  }

  const kurz = (positionen: readonly { category: string | null; taxRate: number; net: number; tax: number }[]) =>
    positionen.map((p) => [p.category, p.taxRate, p.net, p.tax]);

  const beleg = (positions: DocumentInput["positions"], amounts: DocumentInput["amounts"]): DocumentInput => ({
    supplierName: "Beispiel Hosting GmbH",
    supplierUstId: "",
    invoiceNumber: "R-1001",
    documentDate: "2026-11-30",
    dueDate: null,
    payment: "bank",
    note: "",
    amounts,
    positions,
  });

  function rundreise(input: DocumentInput) {
    const { doc, zeilen, belegpositionen } = gespeichert(input);
    const wieder = speichern(stand.eingabeAusStand(doc, zeilen, belegpositionen));
    return { vorher: belegpositionen, zeilen, wieder };
  }

  it("gibt nur einer Entnahme ihre Steuer mit, die übrigen verteilt das Speichern", () => {
    const input = beleg(
      [
        { category: "telefon", taxRate: 1900, net: 7_501 },
        { category: "privatentnahme", taxRate: 1900, net: 2_500, tax: 475, parentId: 1 },
      ],
      [{ taxRate: 1900, net: 10_001, tax: 1_900 }],
    );
    const { doc, zeilen, belegpositionen } = gespeichert(input);
    const ausStand = stand.eingabeAusStand(doc, zeilen, belegpositionen);
    expect(ausStand.positions?.map((p) => [p.category, p.tax, p.parentId])).toEqual([
      ["telefon", null, null],
      ["privatentnahme", 475, 1],
    ]);
    expect(kurz(speichern(ausStand).positionen)).toEqual(kurz(belegpositionen));
  });

  it("verteilt eine Steuer laut Rechnung, die mehr als einen Cent je Position abweicht, wieder wie gespeichert", () => {
    const { vorher, wieder } = rundreise(
      beleg(
        [
          { category: "software", taxRate: 1900, net: 5_000 },
          { category: "buero", taxRate: 1900, net: 5_000 },
          { category: "sonstiges", taxRate: 700, net: 2_000 },
        ],
        [
          { taxRate: 1900, net: 10_000, tax: 1_905 },
          { taxRate: 700, net: 2_000, tax: 140 },
        ],
      ),
    );
    expect(vorher.filter((p) => p.taxRate === 1900).reduce((s, p) => s + p.tax, 0)).toBe(1_905);
    expect(kurz(wieder.positionen)).toEqual(kurz(vorher));
  });

  it("übernimmt Kopf, Steuerbehandlung, Anteil je Satz und Anlage, ohne Gesamt laut Beleg und Abrechnung", () => {
    const { doc, zeilen, belegpositionen } = gespeichert(
      beleg([{ category: "anlage", taxRate: 1900, net: 120_000 }], [{ taxRate: 1900, net: 120_000, tax: 22_800, vorsteuerAnteil: 5_000 }]),
    );
    const anlage: NonNullable<Document["asset"]> = { name: "Laptop", kind: "edv", method: "digital", usefulLifeMonths: 12 };
    const ausStand = stand.eingabeAusStand({ ...doc, asset: anlage, vorsteuerAnteil: 8_000, serviceTo: "2026-11-30" }, zeilen, belegpositionen);
    expect(ausStand).toMatchObject({ supplierName: "Beispiel Hosting GmbH", serviceTo: "2026-11-30", vorsteuerAnteil: 8_000, asset: anlage, currency: "EUR" });
    expect(ausStand.amounts).toEqual([{ taxRate: 1900, net: 120_000, tax: 22_800, vorsteuerAnteil: 5_000, originalNet: null, originalTax: null }]);
    expect(ausStand).not.toHaveProperty("statedGross");
    expect(ausStand).not.toHaveProperty("abrechnung");
  });

  it("Der Vergleich unterscheidet eine andere Verteilung der Steuer und übergeht Kennungen und Sätze über 0,00 €", () => {
    const { zeilen, belegpositionen } = gespeichert(beleg([{ category: "software", taxRate: 1900, net: 1_000 }], [{ taxRate: 1900, net: 1_000, tax: 190 }]));
    const leer = { ...zeilen[0]!, id: "leer", taxRate: 700, net: 0, tax: 0 };
    expect(stand.saetzeStand([leer, ...zeilen.map((a) => ({ ...a, id: "andere" }))], false)).toBe(stand.saetzeStand(zeilen, false));
    expect(stand.saetzeStand([{ ...zeilen[0]!, tax: 191 }], false)).not.toBe(stand.saetzeStand(zeilen, false));
    expect(stand.positionenStand([{ ...belegpositionen[0]!, tax: 191 }], false)).not.toBe(stand.positionenStand(belegpositionen, false));
  });

  it("nimmt bei Fremdwährung die Beträge laut Beleg und nur einen eigenen Kurs mit, nicht den aus der Kurstabelle", () => {
    const { doc, zeilen, belegpositionen } = gespeichert(
      beleg([{ category: "software", taxRate: 1900, net: 9_091 }], [{ taxRate: 1900, net: 9_091, tax: 1_727 }]),
    );
    const usd = zeilen.map((a) => ({ ...a, originalNet: 10_000, originalTax: 1_900 }));
    const positionen = [{ ...belegpositionen[0]!, originalNet: 10_000 }];
    const mitKurs = (exchangeRateSource: Document["exchangeRateSource"]) =>
      stand.eingabeAusStand({ ...doc, currency: "USD", exchangeRate: "1.100000", exchangeRateSource, exchangeRateDate: "2026-11-01" }, usd, positionen);
    expect(mitKurs("ust")).toMatchObject({ currency: "USD", exchangeRate: null, positions: [{ net: 10_000, tax: null }] });
    expect(mitKurs("ust_vorlaeufig").exchangeRate).toBeNull();
    expect(mitKurs("manuell")).toMatchObject({ exchangeRate: "1.100000", exchangeRateDate: "2026-11-01" });
    expect(mitKurs("tageskurs").exchangeRate).toBe("1.100000");
    // Ein anderer Kurs ändert nur Euro: im Vergleich dieselbe Kontierung, ein anderer Betrag laut Beleg nicht
    expect(stand.saetzeStand([{ ...usd[0]!, net: 8_000, tax: 1_520 }], true)).toBe(stand.saetzeStand(usd, true));
    expect(stand.positionenStand([{ ...positionen[0]!, net: 8_000, tax: 1_520 }], true)).toBe(stand.positionenStand(positionen, true));
    expect(stand.saetzeStand([{ ...usd[0]!, originalTax: 1_901 }], true)).not.toBe(stand.saetzeStand(usd, true));
    expect(stand.positionenStand([{ ...positionen[0]!, originalNet: 9_999 }], true)).not.toBe(stand.positionenStand(positionen, true));
  });
});
