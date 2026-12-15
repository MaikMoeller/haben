import { describe, expect, it, vi } from "vitest";

vi.mock("../../db/index.ts", () => ({ db: {}, schema: {} }));
const { blockerFor } = await import("./legacy-open-gruende.ts");

describe("Neutraler Grund Umsatzsteuer", () => {
  it("nennt die Option mit ihrem Namen aus „Buchen als“ (#3029)", () => {
    const voucher = {
      number: "B-1",
      contactName: "Finanzamt",
      categories: [],
      tax: 1900,
      direction: "ausgabe",
      source: "sevdesk",
      currency: "EUR",
      date: "2025-01-01",
      type: "x",
      taxes: [],
      gross: 100,
      raw: {},
    } as never;
    const input = {
      state: { open: 100, issue: null },
      cutoff: "2025-12-31",
      hasPdf: true,
      fileState: null,
      accountKinds: ["umsatzsteuer"],
      rechtsform: "einzelunternehmen",
      effectiveGross: 100,
      accountingTypeUnclear: false,
    } as never;
    expect(blockerFor(voucher, input)).toBe(
      "Umsatzsteuer an das Finanzamt – kein Beleg in Haben; die Zahlung im Bankabgleich als „Umsatzsteuer-Voranmeldung (Zahlung oder Erstattung)“ zuordnen",
    );
  });
});
