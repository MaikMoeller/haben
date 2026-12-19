import type { ParsedStatement } from "@haben/import";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../db/index.ts", () => ({ schema: {} }));

import { abrufNachStilllegungAblehnen, dateiBisStilllegung } from "./datei-stilllegung.ts";

const auszug = (tage: string[], periodTo?: string) =>
  ({ format: "dkb-csv", transactions: tage.map((bookingDate) => ({ bookingDate })), periodTo, warnings: [] }) as unknown as ParsedStatement;

describe("Datei und Abruf für ein stillgelegtes Konto (#2899)", () => {
  it("lässt eine Datei bis zum letzten Tag unverändert", () => {
    expect(dateiBisStilllegung(auszug(["2026-09-30", "2026-10-02"], "2026-10-02"), "2026-10-02")).toBeNull();
  });

  it("kürzt die Datei auf den letzten Tag und nennt, was wegfällt", () => {
    const teil = dateiBisStilllegung(auszug(["2026-10-02", "2026-10-03", "2026-10-09"], "2026-10-31"), "2026-10-02");
    expect(teil?.statement.transactions.map((t) => t.bookingDate)).toEqual(["2026-10-02"]);
    expect(teil?.statement.periodTo).toBe("2026-10-02");
    expect(teil?.stilllegungAusgelassen).toEqual({ anzahl: 2, von: "2026-10-03", bis: "2026-10-09", closedOn: "2026-10-02" });
  });

  it("lässt den letzten Auszug ganz, mit Zeitraum und Endsaldo, wenn er länger reicht, aber danach keinen Umsatz nennt", () => {
    expect(dateiBisStilllegung(auszug(["2026-10-01"], "2026-10-31"), "2026-10-02")).toBeNull();
  });

  it("lehnt die Lieferung eines Abrufs mit Umsätzen nach dem letzten Tag ab, bis dahin nicht", () => {
    const konto = { name: "Altes Konto", closedOn: "2026-10-02" };
    expect(() => abrufNachStilllegungAblehnen(auszug(["2026-10-02"]), konto)).not.toThrow();
    expect(() => abrufNachStilllegungAblehnen(auszug(["2026-10-03"]), konto)).toThrow(/seit dem 02\.10\.2026 stillgelegt/);
    expect(() => abrufNachStilllegungAblehnen(auszug(["2026-10-03"]), { name: "Läuft", closedOn: null })).not.toThrow();
  });
});
