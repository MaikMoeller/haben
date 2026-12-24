import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Ohne DOM: useState durch Zellen ersetzt (wie StorePayoutBox.test.ts), der Hook als Funktion aufgerufen. Von 100,00 € ist
 * schon ein Teil gebucht, 90,00 € sind offen.
 */
const { zustand, aufrufe } = vi.hoisted(() => ({
  zustand: { index: 0, zellen: [] as unknown[] },
  aufrufe: { allocateFn: vi.fn(), restFn: vi.fn() },
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useRef: () => ({ current: null }),
  useState: (start: unknown) => {
    const index = zustand.index++;
    if (index >= zustand.zellen.length) zustand.zellen.push(typeof start === "function" ? (start as () => unknown)() : start);
    const setzen = (neu: unknown) => {
      zustand.zellen[index] = typeof neu === "function" ? (neu as (alt: unknown) => unknown)(zustand.zellen[index]) : neu;
    };
    return [zustand.zellen[index], setzen];
  },
}));
vi.mock("@tanstack/react-router", () => ({
  getRouteApi: () => ({ useLoaderData: () => ({ gemeldeteMonate: [], gbrPartners: null }), useRouteContext: () => ({ rechtsform: "einzelunternehmen" }) }),
  useNavigate: () => vi.fn(),
  useRouter: () => ({ invalidate: vi.fn() }),
}));
vi.mock("./-bank-zuordnung-aufrufe.ts", () => ({ useZuordnungsAufrufe: () => aufrufe }));
import type { Detail } from "./-bank-daten.ts";
import { type Optionen, useZuordnung, type Zuordnung } from "./-bank-zuordnung-zustand.ts";

const optionen = {
  directKinds: [{ value: "privat", label: "Privat" }],
  steuerOptionen: { steuerarten: [], steuerPosten: [] },
  darlehenOptionen: { loans: [], loanParts: [] },
  kategorieOptionen: { kategorien: [], ownAccounts: [], kleinunternehmer: false },
  ueberzahlungOptionen: { angeboten: true, offen: [] },
  kostenstellen: [],
  kostenVorgabe: {},
} as unknown as Optionen;
const transaction = { id: "t", bookingDate: "2026-10-05", amount: 10_000, open: 9_000 };

function panel(angaben: object, mode?: "direct", umsatz: object = transaction): Zuordnung {
  const detail = { transaction: umsatz, reassignment: [], suggestions: [], candidates: [], direct: null, ...angaben } as unknown as Detail;
  const rendern = () => {
    zustand.index = 0;
    return useZuordnung(detail, optionen, undefined, null, false);
  };
  const z = rendern();
  if (mode) z.wahl.setMode(mode);
  return rendern();
}
const treffer = (item: object, angaben: object = {}) => ({
  suggestions: [
    { item: { type: "invoice", id: "r", number: "2026-1", date: "2026-10-01", open: 11_900, partyName: "Nordwerk", ...item }, amount: 9_000, ...angaben },
  ],
});
const gelernt = (kind: string) => ({ direct: { kind, kategorie: { kategorie: "sonstiges", steuersatz: 1900 } } });
const korrektur = { openCorrections: [{ id: "k", number: "2026-2", open: -2_380 }], skontoNachKorrektur: [{ payable: 9_000, paidBy: "2026-10-31" }] };

beforeEach(() => {
  zustand.zellen.length = 0;
  for (const fn of Object.values(aufrufe)) fn.mockReset().mockResolvedValue({ ok: true });
});

describe("Jede Buchung aus dem Panel schickt den offenen Betrag mit, den es zeigt, und den Rest, den der Knopf nennt (haben#3790)", () => {
  it.each([
    ["Rechnung zuordnen", treffer({}), undefined, { kind: "invoice", invoiceId: "r" }],
    ["direkt als Privat", {}, "direct", { kind: "privat" }],
    ["direkt auf eine Kategorie", gelernt("kategorie"), "direct", { kind: "kategorie" }],
    ["direkt als Aufladung", gelernt("aufladung"), "direct", { kind: "aufladung" }],
  ] as const)("%s", async (_, angaben, mode, ziel) => {
    await panel(angaben, mode).submitAllocation();
    expect(aufrufe.allocateFn).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ ...ziel, transactionId: "t", offen: 9_000 }) });
  });

  it.each([
    ["Zuordnen mit Skonto", treffer({ open: 9_200 }, { skonto: 200 }), (z: Zuordnung) => z.submitAllocation(), { rest: "skonto", restBetrag: 200 }],
    ["Zuordnen mit Korrektur und Skonto", treffer(korrektur), (z: Zuordnung) => z.submitAllocation(), { rest: "skonto", korrekturen: ["k"], restBetrag: 520 }],
    // Als besten Treffer bucht das der Hauptknopf, für einen gewählten Posten der Knopf unter „Mit Korrektur zuordnen“
    [
      "Mit Korrektur zuordnen, Rest als Skonto",
      treffer(korrektur),
      (z: Zuordnung) => z.rest.bookKorrekturSkonto(),
      { rest: "skonto", korrekturen: ["k"], restBetrag: 520 },
    ],
    ["Rest als Skonto", treffer({}), (z: Zuordnung) => z.rest.bookRest("skonto"), { rest: "skonto", restBetrag: 2_900 }],
    ["Rest als Forderungsausfall", treffer({}), (z: Zuordnung) => z.rest.bookRest("forderungsausfall"), { rest: "forderungsausfall", restBetrag: 2_900 }],
    ["Rest als Kursdifferenz", treffer({ currency: "USD" }), (z: Zuordnung) => z.rest.bookRest("kursdifferenz"), { rest: "kursdifferenz", restBetrag: 2_900 }],
    [
      "Mehr gezahlt als offen, als Kursdifferenz",
      treffer({ currency: "USD", open: 8_500 }),
      (z: Zuordnung) => z.rest.bookRest("kursdifferenz"),
      { rest: "kursdifferenz", restBetrag: -500 },
    ],
  ] as const)("%s", async (_, angaben, buchen, ziel) => {
    await buchen(panel(angaben));
    expect(aufrufe.restFn).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ ...ziel, transactionId: "t", offen: 9_000 }) });
  });

  it("Skonto erhalten: Bei einem Ausgang sind Umsatz und Rest negativ, wie auf dem Server", async () => {
    const beleg = { type: "document", id: "b", number: "L-1", date: "2026-10-01", open: -11_900, partyName: "Codewerk" };
    await panel({ suggestions: [{ item: beleg, amount: -9_000 }] }, undefined, { ...transaction, amount: -10_000, open: -9_000 }).rest.bookRest(
      "skontoErhalten",
    );
    const target = { kind: "document", documentId: "b" };
    expect(aufrufe.restFn).toHaveBeenCalledExactlyOnceWith({
      data: expect.objectContaining({ target, rest: "skontoErhalten", offen: -9_000, restBetrag: -2_900 }),
    });
  });
});
