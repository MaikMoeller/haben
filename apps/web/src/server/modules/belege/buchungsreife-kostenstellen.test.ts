import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://haben:haben@localhost:5432/haben_unit";
  process.env.BETTER_AUTH_SECRET ??= "x".repeat(32);
  process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
  process.env.HABEN_ENCRYPTION_KEY ??= Buffer.alloc(32, 1).toString("base64");
});

import { belegZeilen } from "./belegbuchung.ts";
import { bookingIssues } from "./buchungsreife.ts";
import type { Document, DocumentAmount } from "./documents.ts";
import type { Belegposition } from "./positionen.ts";

const baseDoc = (overrides: Partial<Document> = {}): Document =>
  ({
    id: "00000000-0000-4000-8000-000000000001",
    sha256: "a".repeat(64),
    filename: "beleg.pdf",
    mimeType: "application/pdf",
    size: 100,
    supplierName: "Muster GmbH",
    supplierUstId: "",
    supplierContactId: null,
    invoiceNumber: "RE-1",
    documentDate: "2026-06-15",
    dueDate: null,
    serviceFrom: null,
    serviceTo: null,
    category: null,
    ownAccountId: null,
    kost1Id: null,
    kost2Id: null,
    payment: "bank",
    note: "",
    privateShare: 0,
    vorsteuerAbzug: true,
    vorsteuerAnteil: null,
    erstattetBezahltes: false,
    teilleistungen13b: false,
    averageTaxRateApplies: false,
    reverseCharge: null,
    asset: null,
    currency: "EUR",
    exchangeRate: null,
    exchangeRateSource: null,
    exchangeRateDate: null,
    net: 10_000,
    tax: 1_900,
    gross: 11_900,
    statedGross: null,
    status: "neu",
    lockedAt: null,
    uploadedAt: new Date("2026-06-15T10:00:00Z"),
    updatedAt: new Date("2026-06-15T10:00:00Z"),
    extraction: null,
    extractionStatus: "fertig",
    extractionError: null,
    extractionQueuePosition: null,
    extractedBy: null,
    externalSource: null,
    externalId: null,
    replacesDocumentId: null,
    recurringDocumentId: null,
    recurringPeriod: null,
    ...overrides,
  }) as Document;

const amount = (overrides: Partial<DocumentAmount> = {}): DocumentAmount =>
  ({
    id: "00000000-0000-4000-8000-000000000010",
    documentId: "00000000-0000-4000-8000-000000000001",
    taxRate: 1900,
    net: 10_000,
    tax: 1_900,
    vorsteuerAnteil: null,
    originalNet: null,
    originalTax: null,
    ...overrides,
  }) as DocumentAmount;

const pos = (position: number, overrides: Partial<Belegposition>): Belegposition => ({
  position,
  category: "kfzBetrieb",
  ownAccountId: null,
  kost1Id: null,
  kost2Id: null,
  taxRate: 1900,
  net: 5_000,
  tax: 950,
  description: "",
  originalNet: null,
  ...overrides,
});

const KOST_A = "00000000-0000-4000-8000-000000000101";
const KOST_B = "00000000-0000-4000-8000-000000000102";

describe("bookingIssues mit verschiedenen Kostenstellen derselben Kategorie (#313)", () => {
  it("meldet Fremdwährung mit Aufteilung schon vor dem Buchen", () => {
    const doc = baseDoc({ currency: "USD", exchangeRate: "1.0800" });
    const amounts = [amount({ originalNet: 10_800, originalTax: 2_052 })];
    const positionen = [
      pos(1, { kost1Id: KOST_A, net: 6_000, tax: 1_140, originalNet: 6_480 }),
      pos(2, { kost1Id: KOST_B, net: 4_000, tax: 760, originalNet: 4_320 }),
    ];
    expect(bookingIssues(doc, amounts, "2026-06-20", positionen)).toContain("Fremdwährung mit Aufteilung wird nicht unterstützt");
  });

  it("meldet innergemeinschaftlichen Erwerb mit Aufteilung schon vor dem Buchen", () => {
    const doc = baseDoc({ reverseCharge: "ig_erwerb", supplierUstId: "ATU12345678", gross: 10_000 });
    const positionen = [pos(1, { kost1Id: KOST_A, net: 6_000, tax: 1_140 }), pos(2, { kost1Id: KOST_B, net: 4_000, tax: 760 })];
    expect(bookingIssues(doc, [amount()], "2026-06-20", positionen)).toContain("Innergemeinschaftlicher Erwerb mit Aufteilung wird nicht unterstützt");
  });

  it("meldet eine auf Kostenstellen aufgeteilte Anlage schon vor dem Buchen", () => {
    const doc = baseDoc({
      asset: { name: "PKW", kind: "kfz", method: "linear", usefulLifeMonths: 72 },
    });
    const positionen = [
      pos(1, { category: "anlage", kost1Id: KOST_A, net: 6_000, tax: 1_140 }),
      pos(2, { category: "anlage", kost1Id: KOST_B, net: 4_000, tax: 760 }),
    ];
    expect(bookingIssues(doc, [amount()], "2026-06-20", positionen)).toContain("„PKW“: Alle Positionen brauchen dieselbe Kostenstelle");
  });

  it("lässt dieselbe Kostenstelle über mehrere Steuersätze in Fremdwährung zu", () => {
    const doc = baseDoc({ currency: "USD", exchangeRate: "1.0800" });
    const amounts = [
      amount({ taxRate: 1900, net: 6_000, tax: 1_140, originalNet: 6_480, originalTax: 1_231 }),
      amount({ taxRate: 700, net: 4_000, tax: 280, originalNet: 4_320, originalTax: 302 }),
    ];
    const positionen = [
      pos(1, { taxRate: 1900, kost1Id: KOST_A, net: 6_000, tax: 1_140, originalNet: 6_480 }),
      pos(2, { taxRate: 700, kost1Id: KOST_A, net: 4_000, tax: 280, originalNet: 4_320 }),
    ];
    expect(bookingIssues(doc, amounts, "2026-06-20", positionen)).toEqual([]);
  });
});

describe("Abrechnung: eigene Konten und Kostenstellen (#3212)", () => {
  const abrechnung = { aufwand: 11_900, zahlungen: [], saldo: null, kostensumme: 11_900, betrag: 11_900 };

  it("hält bei zwei Kostenstellen an, statt die Differenz still auf die Kategorie zu buchen", () => {
    const doc = baseDoc({ abrechnung });
    const positionen = [
      pos(1, { category: "kfzBetrieb", kost1Id: KOST_A, net: 5_000, tax: 950 }),
      pos(2, { category: "kfzBetrieb", kost1Id: KOST_B, net: 5_000, tax: 950 }),
    ];
    expect(bookingIssues(doc, [amount()], "2026-06-20", positionen).join(" ")).toMatch(
      /Bei einer Abrechnung bucht die Differenz auf eine Kontierung \(Kategorie, eigenes Konto, Kostenstelle\); die Positionen tragen mehrere/,
    );
  });

  it("hält bei zwei eigenen Konten an", () => {
    const doc = baseDoc({ abrechnung });
    const positionen = [
      pos(1, { category: "kfzBetrieb", ownAccountId: "00000000-0000-4000-8000-000000000201", net: 5_000, tax: 950 }),
      pos(2, { category: "kfzBetrieb", ownAccountId: "00000000-0000-4000-8000-000000000202", net: 5_000, tax: 950 }),
    ];
    expect(bookingIssues(doc, [amount()], "2026-06-20", positionen).join(" ")).toMatch(/die Positionen tragen mehrere/);
  });

  it("lässt eine rein private Abrechnung zu, statt mehrere Kontierungen zu melden", () => {
    const doc = baseDoc({ abrechnung });
    const positionen = [pos(1, { category: "privatentnahme", net: 5_000, tax: 950 }), pos(2, { category: "privatentnahme", net: 5_000, tax: 950 })];
    expect(bookingIssues(doc, [amount()], "2026-06-20", positionen)).toEqual([]);
  });

  it("lässt eine Kontierung zu und bucht die Differenz auf das eigene Konto mit Kostenstellen", () => {
    const doc = baseDoc({ abrechnung });
    const positionen = [
      pos(1, { category: "kfzBetrieb", ownAccountId: "00000000-0000-4000-8000-000000000201", kost1Id: KOST_A, net: 5_000, tax: 950 }),
      pos(2, { category: "kfzBetrieb", ownAccountId: "00000000-0000-4000-8000-000000000201", kost1Id: KOST_A, net: 5_000, tax: 950 }),
    ];
    expect(bookingIssues(doc, [amount()], "2026-06-20", positionen)).toEqual([]);
    const lines = belegZeilen(
      doc,
      [amount()],
      positionen,
      { kontenrahmen: "SKR03", rechtsform: "einzelunternehmen" },
      true,
      new Map([["00000000-0000-4000-8000-000000000201", "4999"]]),
      new Map(positionen.map((p) => [p, { kost1: "KST1", kost2: "KST2" }])),
    );
    expect(lines.some((l) => l.account === "4999" && l.kost1 === "KST1" && l.kost2 === "KST2")).toBe(true);
  });
});
