import { describe, expect, it, vi } from "vitest";

vi.mock("../../db/index.ts", () => ({ db: {}, schema: {} }));

const { vatPaymentBlocker } = await import("./legacy-open-ust.ts");
const { sevdeskAccountKinds } = await import("./sevdesk-kategorie.ts");

describe("vatPaymentBlocker", () => {
  const base = {
    number: "UStVA-2025-12",
    contactName: "Finanzamt Bremen-Mitte",
    categories: [],
    tax: 0,
  } as unknown as Parameters<typeof vatPaymentBlocker>[0];

  it("meldet bei leerer Positionsliste (accountKinds = []) keine Sondervorauszahlung", () => {
    const accountKinds = sevdeskAccountKinds([], [], new Map());
    expect(accountKinds).toEqual([]);
    expect(vatPaymentBlocker(base, accountKinds)).toBe(
      "Umsatzsteuer an das Finanzamt – kein Beleg in Haben; die Zahlung im Bankabgleich als „Umsatzsteuer-Voranmeldung (Zahlung oder Erstattung)“ zuordnen",
    );
  });

  it("nennt bei Sondervorauszahlung den passenden Zweck im Bankabgleich", () => {
    expect(vatPaymentBlocker(base, ["sondervorauszahlung"])).toBe(
      "Umsatzsteuer an das Finanzamt – kein Beleg in Haben; die Zahlung im Bankabgleich als „Sondervorauszahlung bei Dauerfristverlängerung (Zahlung oder Erstattung)“ zuordnen",
    );
  });
});
