import { beforeEach, describe, expect, it, vi } from "vitest";

/* Ohne DOM: useState durch Zellen ersetzt (wie -bank-zuordnung-rest.test.ts), der Hook als Funktion aufgerufen. */
const { zustand, router } = vi.hoisted(() => ({
  zustand: { index: 0, zellen: [] as unknown[] },
  router: { invalidate: vi.fn(), navigate: vi.fn() },
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (start: unknown) => {
    const index = zustand.index++;
    if (index >= zustand.zellen.length) zustand.zellen.push(start);
    const setzen = (neu: unknown) => {
      zustand.zellen[index] = typeof neu === "function" ? (neu as (alt: unknown) => unknown)(zustand.zellen[index]) : neu;
    };
    return [zustand.zellen[index], setzen];
  },
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => router.navigate, useRouter: () => ({ invalidate: router.invalidate }) }));
import { useAusfuehren } from "./-bank-zuordnung-ausfuehren.ts";
import type { Detail } from "./-bank-daten.ts";

const alt = {} as Detail;
const rendern = (detail = alt) => {
  zustand.index = 0;
  return useAusfuehren(detail, "naechster");
};

beforeEach(() => {
  zustand.zellen.length = 0;
  router.invalidate.mockReset().mockResolvedValue(undefined);
  router.navigate.mockReset().mockResolvedValue(undefined);
});

describe("Sperre des Panels nach einer Buchung (haben#3790)", () => {
  it("bleibt, bis neue Details im Panel stehen", async () => {
    await rendern().runAndAdvance(async () => undefined, true);
    expect(rendern()).toMatchObject({ busy: true, notice: null });
    const neu = {} as Detail;
    rendern(neu); // setState beim Rendern: React rendert gleich noch einmal, der Ersatz hier nicht
    expect(rendern(neu).busy).toBe(false);
  });

  it.each([
    ["das Neuladen", router.invalidate],
    ["der Wechsel zum nächsten Umsatz", router.navigate],
  ])("endet mit einer Meldung, wenn %s scheitert", async (_, schritt) => {
    schritt.mockRejectedValue(new Error("Keine Verbindung"));
    expect(await rendern().runAndAdvance(async () => undefined, true)).toBe(false);
    expect(rendern()).toMatchObject({ busy: false, notice: { tone: "danger", text: "Keine Verbindung" } });
  });
});
