import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* Ohne DOM: useState durch Zellen ersetzt (wie -bank-zuordnung-rest.test.ts), die Bauteile als Funktion aufgerufen */
const { zustand, aufrufe } = vi.hoisted(() => ({
  zustand: { index: 0, zellen: [] as unknown[] },
  aufrufe: { createLoanFn: vi.fn(), updateLoanCostCentersFn: vi.fn(), getLoans: vi.fn() },
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useRef: () => ({ current: null }),
  useState: (start: unknown) => {
    const index = zustand.index++;
    if (index >= zustand.zellen.length) zustand.zellen.push(start);
    return [zustand.zellen[index], (neu: unknown) => (zustand.zellen[index] = neu)];
  },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (optionen: object) => ({ ...optionen, useLoaderData: () => daten }),
  useRouter: () => ({ invalidate: vi.fn() }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("../../server/functions/darlehen.ts", () => aufrufe);
import { BankKostenstellenWahl } from "./-bank-kostenstellen.tsx";
import { KostenstellenDialog, kostenstellenText } from "./-darlehen-kostenstellen.tsx";
import { Route } from "./darlehen.tsx";

const stelle = (id: string, dimension: "kost1" | "kost2", archivedAt: Date | null = null) => ({ id, code: id.toUpperCase(), name: id, dimension, archivedAt });
const kostenstellen = [stelle("k1", "kost1"), stelle("k2", "kost1"), stelle("p1", "kost2"), stelle("alt", "kost2", new Date("2026-01-01"))];
const daten = { loans: [], kostenstellen, lenders: [], terms: [], purposes: [] };

type Element = ReactElement<Record<string, unknown>>;
type Bauteil = (props: object) => unknown;
/** Alle Elemente unter `knoten`, ohne die Bauteile darin zu rendern */
const elemente = (knoten: unknown): Element[] => {
  if (Array.isArray(knoten)) return knoten.flatMap(elemente);
  if (typeof knoten !== "object" || knoten === null || !("props" in knoten)) return [];
  const element = knoten as Element;
  return [element, ...elemente(element.props.children)];
};
function bedienen(bauteil: Bauteil, props: object) {
  const finden = (type: unknown) => {
    zustand.index = 0;
    return elemente(bauteil(props)).find((e) => e.type === type)!.props;
  };
  return {
    waehlen: (wahl: object) => (finden(BankKostenstellenWahl).onChange as (wahl: object) => void)(wahl),
    absenden: () => (finden("form").onSubmit as (event: object) => void)({ preventDefault: () => {}, currentTarget: { reset: () => {} } }),
  };
}

/** Die Auswahlfelder ohne `useState` liest das Formular über FormData; hier zählen sie nicht */
function LeeresFormular() {
  return { get: () => null };
}

beforeEach(() => {
  zustand.zellen.length = 0;
  for (const fn of Object.values(aufrufe)) fn.mockReset().mockResolvedValue({ ok: true });
  vi.stubGlobal("FormData", LeeresFormular);
  return () => vi.unstubAllGlobals();
});

describe("Kostenstellen am Darlehen (#3672)", () => {
  it("Anlegen schickt KOST1 und KOST2", () => {
    const seite = elemente((Route as unknown as { component: Bauteil }).component({}));
    const anlegen = seite.find((e) => typeof e.type === "function" && e.type.name === "NeuesDarlehen")!;
    zustand.zellen.length = 0;
    // Zellen von useAction (busy, notice), danach der Name
    const formular = bedienen(anlegen.type as Bauteil, anlegen.props);
    formular.waehlen({ kost1Id: "k1", kost2Id: "p1" });
    zustand.zellen[2] = "Hausbank";
    formular.absenden();
    expect(aufrufe.createLoanFn).toHaveBeenCalledExactlyOnceWith({
      data: expect.objectContaining({ name: "Hausbank", defaultKost1Id: "k1", defaultKost2Id: "p1" }),
    });
  });

  it.each([
    ["ohne Änderung die bisherigen", undefined, { defaultKost1Id: "k1", defaultKost2Id: "alt" }],
    ["geändert und geleert", { kost1Id: "k2", kost2Id: null }, { defaultKost1Id: "k2", defaultKost2Id: null }],
    ["KOST2 gewählt", { kost1Id: null, kost2Id: "p1" }, { defaultKost1Id: null, defaultKost2Id: "p1" }],
  ])("Ändern schickt %s", (_, wahl, erwartet) => {
    const loan = { id: "l", name: "Hausbank", defaultKost1Id: "k1", defaultKost2Id: "alt" };
    const dialog = bedienen(KostenstellenDialog as Bauteil, { loan, kostenstellen, onClose: () => {} });
    if (wahl) dialog.waehlen(wahl);
    dialog.absenden();
    expect(aufrufe.updateLoanCostCentersFn).toHaveBeenCalledExactlyOnceWith({ data: { id: "l", ...erwartet } });
  });

  it.each([
    [{ defaultKost1Id: "k1", defaultKost2Id: "alt" }, "KOST1 K1 · KOST2 ALT (archiviert)"],
    [{ defaultKost1Id: null, defaultKost2Id: null }, "–"],
  ])("Liste: %j", (vorgabe, text) => {
    expect(kostenstellenText(kostenstellen, vorgabe)).toBe(text);
  });
});
