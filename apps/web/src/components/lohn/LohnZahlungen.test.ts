import { describe, expect, it, vi } from "vitest";

/*
 * Vorgabe des Ausführungsdatums (#2889): Die Karte ist schon da, bevor etwas festgeschrieben ist.
 *
 * Zustand über mehrere Renderings derselben Instanz, wie ihn React bei gleichbleibendem key hält: useState merkt sich den
 * Startwert des ersten Renderings.
 */
const h = vi.hoisted(() => ({ slots: [] as unknown[], i: 0 }));
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  useState: (init: unknown) => {
    const n = h.i++;
    if (!(n in h.slots)) h.slots[n] = typeof init === "function" ? (init as () => unknown)() : init;
    return [h.slots[n], (v: unknown) => (h.slots[n] = v)];
  },
}));
vi.mock("@tanstack/react-router", () => ({ Link: () => null, useRouter: () => ({ invalidate: async () => {} }) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("../../server/functions/sepa.ts", () => ({ createLohnTransferFn: async () => ({}) }));

type El = { type: unknown; props: Record<string, unknown> & { children?: unknown } };

function finde(node: unknown, type: unknown): El | null {
  if (Array.isArray(node)) return node.map((n) => finde(n, type)).find(Boolean) ?? null;
  if (!node || typeof node !== "object" || !("props" in node)) return null;
  const el = node as El;
  return el.type === type ? el : finde(el.props.children, type);
}

const konten = [{ id: "k", name: "Geschäftskonto", iban: "DE89370400440532013000", purpose: "geschaeft" }];
const leer = { abrechnungen: [], nurNochOffen: null, accounts: konten, today: "2026-10-20" };
const mitAbrechnung = {
  ...leer,
  abrechnungen: [
    {
      payslipId: "p",
      employeeId: "e",
      name: "Mia Aushilfe",
      year: 2026,
      month: 10,
      zahltag: "2026-10-30",
      amount: 500_00,
      iban: "DE02120300000000202051",
      ibanGeaendert: false,
      gebucht: true,
      problem: null,
      warning: null,
      ueberweisungen: [],
    },
  ],
};

async function ausfuehrungsdatum(verlauf: object[]) {
  const { LohnZahlungen } = await import("./LohnZahlungen.tsx");
  const { KontoUndDatum } = await import("../SepaDatei.tsx");
  h.slots = [];
  let tree: unknown;
  for (const data of verlauf) {
    h.i = 0;
    tree = LohnZahlungen({ name: "Oktober 2026", data: data as never });
  }
  return finde(tree, KontoUndDatum)!.props.executionDate;
}

describe("Ausführungsdatum der Lohnzahlungen", () => {
  it("Kontrolle: Seite mit festgeschriebener Abrechnung geöffnet, Vorgabe ist der Zahltag", async () => {
    expect(await ausfuehrungsdatum([mitAbrechnung])).toBe("2026-10-30");
  });

  it("Abrechnung auf der offenen Seite festgeschrieben: Vorgabe ist ebenfalls der Zahltag", async () => {
    expect(await ausfuehrungsdatum([leer, mitAbrechnung])).toBe("2026-10-30");
  });
});
