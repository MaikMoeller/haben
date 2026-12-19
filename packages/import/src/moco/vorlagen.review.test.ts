import { describe, expect, it } from "vitest";
import type { MocoCompany, MocoProject, MocoRecurringExpense } from "./types.ts";
import { mapMocoRecurring } from "./vorlagen.ts";

// Review #2669: Werte von Hand gewählt, Felder wie in vorlagen.test.ts
const leistung = (fields: Partial<MocoRecurringExpense> = {}): MocoRecurringExpense => ({
  id: 1,
  start_date: "2026-01-01",
  finish_date: null,
  recur_next_date: "2027-01-01",
  period: "monthly",
  title: "Hosting",
  description: null,
  quantity: 1,
  unit: "Monat",
  unit_price: 29,
  currency: "EUR",
  billable: true,
  service_period_direction: "forward",
  project: { id: 1234, name: "Betreuung" },
  ...fields,
});
const projekt: MocoProject = { id: 1234, identifier: "P001", name: "Betreuung", currency: "EUR", customer: { id: 760, name: "Kunde" } };
const firma: MocoCompany = { id: 760, type: "customer", name: "Kunde", customer_vat: { tax: 19, reverse_charge: false, intra_eu: false } };
const map = (expenses: MocoRecurringExpense[], today = "2026-12-07") =>
  mapMocoRecurring(expenses, new Map([["1234", projekt]]), new Map([["760", firma]]), ["Monat"], today);

describe("Review #2669: Enddaten der Zusatzleistungen", () => {
  it("nennt es, wenn nur ein Teil der Zusatzleistungen ein Ende hat (sonst rechnet die Vorlage sie unbegrenzt ab)", () => {
    // Einrichtungsrate bis Juni 2027, Hosting unbegrenzt: dieselbe Rechnung in MOCO, die Vorlage hat kein Ende
    const [group] = map([leistung({ title: "Einrichtungsrate", finish_date: "2027-06-30" }), leistung({ id: 2 })]);
    expect(group?.ok && group.template.endDate).toBeNull();
    expect(group?.ok && group.hints.join(" ")).toContain("enden");
  });

  it("übernimmt keine Zusatzleistung, deren nächster Termin nach dem Enddatum liegt (MOCO rechnet sie nicht mehr ab)", () => {
    expect(map([leistung({ recur_next_date: "2027-01-01", finish_date: "2026-12-31" })])).toEqual([]);
  });
});
