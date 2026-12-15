import { describe, expect, it } from "vitest";
import type { LegacyPayment } from "../../db/schema.ts";
import { paymentHistoryIssue, visiblePayment } from "./payment-history.ts";

const zeile = (date: string, amount: number) => ({ type: "payment", date, amount, account: null });
const zahlung = (items: LegacyPayment["items"], rest: Partial<LegacyPayment> = {}): LegacyPayment => ({
  status: "cancelled",
  openAmount: 0,
  paidDate: null,
  items,
  ...rest,
});
const beleg = (status: string, payment: LegacyPayment | null, source: "papierkram-export" | "lexoffice" = "papierkram-export") => ({
  source,
  gross: 10_000,
  status,
  payment,
});

describe("Zahlungshistorie stornierter Belege aus dem Papierkram-Export (#3020)", () => {
  const STORNIERT = /Original storniert.*nicht als offener Posten übernehmen/;

  it("meldet den Storno mit Zahlung und Stornozeile", () => {
    expect(paymentHistoryIssue(beleg("voided", zahlung([zeile("2025-11-12", -10_000), zeile("2025-11-13", 10_000)])))).toMatch(STORNIERT);
  });

  it("meldet ihn auch, wenn die Zahlung vor und der Storno nach dem Stichtag liegt", () => {
    expect(paymentHistoryIssue(beleg("voided", zahlung([zeile("2025-12-12", -10_000), zeile("2026-01-13", 10_000)])))).toMatch(STORNIERT);
  });

  it("meldet ihn für gelöschte Belege und für den Bestand aus 0.18.0 mit Zahlungsstand open", () => {
    expect(paymentHistoryIssue(beleg("voided", zahlung([])))).toMatch(STORNIERT);
    expect(paymentHistoryIssue(beleg("voided", zahlung([], { status: "open", openAmount: 10_000 })))).toMatch(STORNIERT);
  });

  it("lässt nicht stornierte Belege und andere Quellen unberührt", () => {
    expect(
      paymentHistoryIssue(beleg("unpaid", zahlung([zeile("2025-12-12", -10_000), zeile("2026-01-13", 10_000)], { status: "open", openAmount: 10_000 }))),
    ).toBeNull();
    expect(paymentHistoryIssue(beleg("paid", zahlung([zeile("2025-12-12", -10_000)], { status: "balanced" })))).toBeNull();
    expect(paymentHistoryIssue(beleg("voided", zahlung([]), "lexoffice"))).toBeNull();
  });

  it("zeigt Zahlung und Stornozeile am stornierten Beleg weiter an", () => {
    const zeilen = [zeile("2025-12-12", -10_000), zeile("2026-01-13", 10_000)];
    expect(visiblePayment(beleg("voided", zahlung(zeilen)))?.items).toEqual(zeilen);
  });
});
