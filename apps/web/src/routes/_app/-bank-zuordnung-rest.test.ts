import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Ohne DOM: useState durch Zellen ersetzt (wie StorePayoutBox.test.ts), der Hook als Funktion aufgerufen. Von 100,00 € ist
 * schon ein Teil gebucht, 90,00 € sind offen.
 */
const { zustand, aufrufe } = vi.hoisted(() => ({
  zustand: { index: 0, zellen: [] as unknown[] },
  aufrufe: { allocateFn: vi.fn(), restFn: vi.fn(), splitFn: vi.fn() },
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
import type { ReactElement } from "react";
import { Aufteilen } from "./-bank-aufteilen.tsx";
import { SplitTargetField, ZielFelder } from "./-bank-aufteilen-felder.tsx";
import { BankKostenstellenWahl } from "./-bank-kostenstellen.tsx";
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

function hook(angaben: object, umsatz: object, angebot: Optionen) {
  const detail = { transaction: umsatz, reassignment: [], suggestions: [], candidates: [], direct: null, ...angaben } as unknown as Detail;
  return () => {
    zustand.index = 0;
    return useZuordnung(detail, angebot, undefined, null, false);
  };
}
function panel(angaben: object, mode?: "direct", umsatz: object = transaction): Zuordnung {
  const rendern = hook(angaben, umsatz, optionen);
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

describe("Gelernte Kostenstellen im Formular (#4522)", () => {
  const stelle = (id: string, dimension: string) => ({ id, code: id, name: id, dimension, archivedAt: null });
  const kostenstellen = [stelle("laden", "kost1"), stelle("werkstatt", "kost1"), stelle("umbau", "kost2")];
  const angebot = { ...optionen, kostenstellen, kostenVorgabe: { kost1Id: "werkstatt", kost2Id: null } } as unknown as Optionen;

  it("stehen statt der Vorgabe des Kontos da, und eine andere Wahl bleibt", () => {
    const rendern = hook({ direct: { kind: "kategorie", kosten: { kost1: ["laden"], kost2: ["umbau"] } } }, transaction, angebot);
    expect(rendern().wahl.kostenZumBuchen).toEqual({ kost1Id: "laden", kost2Id: "umbau" });
    const { kosten } = rendern().wahl;
    kosten.onChange({ ...kosten.wert, kost1Id: null });
    expect(rendern().wahl.kostenZumBuchen).toEqual({ kost1Id: null, kost2Id: "umbau" });
  });

  it.each([
    ["Gelernten", { kosten: { kost1: ["laden"], kost2: ["umbau"] } }, { kost1Id: "laden", kost2Id: "umbau" }],
    ["einer Buchungsregel", { regel: { id: "regel", beschreibung: "Gegenpartei ist „Nordwerk“" } }, { kost1Id: "werkstatt", kost2Id: null }],
  ])("bleiben leer, wer statt des %s Privat wählt (#4523), und stehen danach wieder da", (_, vorschlag, vorher) => {
    const rendern = hook({ direct: { kind: "kategorie", ...vorschlag } }, transaction, angebot);
    rendern().wahl.setDirectKind("privat");
    expect(rendern().wahl.kostenZumBuchen).toEqual({ kost1Id: null, kost2Id: null });
    rendern().wahl.setDirectKind("kategorie");
    expect(rendern().wahl.kostenZumBuchen).toEqual(vorher);
  });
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

  it.each(["skontoErhalten", "nachlassDritter"] as const)("%s: Bei einem Ausgang sind Umsatz und Rest negativ, wie auf dem Server", async (rest) => {
    const beleg = { type: "document", id: "b", number: "L-1", date: "2026-10-01", open: -11_900, partyName: "Codewerk" };
    await panel({ suggestions: [{ item: beleg, amount: -9_000 }] }, undefined, { ...transaction, amount: -10_000, open: -9_000 }).rest.bookRest(rest);
    const target = { kind: "document", documentId: "b" };
    expect(aufrufe.restFn).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ target, rest, offen: -9_000, restBetrag: -2_900 }) });
  });
});

describe("Kostenstellen beim Darlehen: Gebucht wird, was im Panel steht (#3672)", () => {
  const stelle = (id: string, dimension: "kost1" | "kost2", archivedAt: Date | null = null) => ({ id, code: id, name: id, dimension, archivedAt });
  const darlehen = (value: string, defaultKost1Id: string, defaultKost2Id: string | null) => ({ value, label: value, defaultKost1Id, defaultKost2Id });
  const mitDarlehen = {
    ...optionen,
    darlehenOptionen: { loans: [darlehen("haus", "k1", "p1"), darlehen("auto", "k2", null), darlehen("alt", "archiv", "p1")], loanParts: [] },
    kostenstellen: [...["k1", "k2", "k3", "konto"].map((id) => stelle(id, "kost1")), stelle("archiv", "kost1", new Date("2026-01-01")), stelle("p1", "kost2")],
    kostenVorgabe: { kost1Id: "konto", kost2Id: null },
  } as unknown as Optionen;
  const ausgang = { ...transaction, amount: -1_000, open: -1_000 };
  const rate = (loanId: string) => ({ loanId, part: "zins" as const });

  type Schritt = (wahl: Zuordnung["wahl"]) => void;
  it.each<[string, Schritt[], object]>([
    ["Vorgabe des Darlehens, nicht des Kontos", [], { kost1Id: "k1", kost2Id: "p1" }],
    ["eine archivierte Vorgabe zählt nicht", [(w) => w.setDarlehen(rate("alt"))], { kost1Id: null, kost2Id: "p1" }],
    ["geändert und geleert", [(w) => w.kosten.onChange({ kost1Id: "k3", kost2Id: null })], { kost1Id: "k3", kost2Id: null }],
    [
      "nach dem Wechsel des Darlehens wieder dessen Vorgabe",
      [(w) => w.kosten.onChange({ kost1Id: "k3" }), (w) => w.setDarlehen(rate("auto"))],
      { kost1Id: "k2", kost2Id: null },
    ],
    [
      "nach dem Wechsel des Teils weiter die Wahl",
      [(w) => w.kosten.onChange({ kost1Id: "k3" }), (w) => w.setDarlehen(rate("haus"))],
      { kost1Id: "k3", kost2Id: "p1" },
    ],
  ])("Direkt buchen: %s", async (_, schritte, erwartet) => {
    const rendern = hook({}, ausgang, mitDarlehen);
    rendern().wahl.setMode("direct");
    rendern().wahl.setDirectKind("darlehen");
    for (const schritt of schritte) schritt(rendern().wahl);
    await rendern().submitAllocation();
    expect(aufrufe.allocateFn).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ kind: "darlehen", ...erwartet }) });
  });

  it.each<[string, Schritt[], object]>([
    ["ohne Wahl keine, auch nicht die Vorgabe des Kontos", [], { kost1Id: null, kost2Id: null }],
    ["die gewählten", [(w) => w.kosten.onChange({ kost1Id: "k3" })], { kost1Id: "k3", kost2Id: null }],
    [
      "nicht die Wahl für eine Gebühr",
      [(w) => w.setDirectKind("gebuehren"), (w) => w.kosten.onChange({ kost1Id: "k3" }), (w) => w.setDirectKind("privat")],
      { kost1Id: null, kost2Id: null },
    ],
  ])("Privat (#4523): %s", async (_, schritte, erwartet) => {
    const rendern = hook({}, ausgang, mitDarlehen);
    rendern().wahl.setMode("direct");
    rendern().wahl.setDirectKind("privat");
    for (const schritt of schritte) schritt(rendern().wahl);
    await rendern().submitAllocation();
    expect(aufrufe.allocateFn).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ kind: "privat", ...erwartet }) });
  });

  type Element = ReactElement<Record<string, unknown>>;
  /** Alle Elemente unter `knoten`, ohne die Bauteile darin zu rendern */
  const elemente = (knoten: unknown): Element[] => {
    if (Array.isArray(knoten)) return knoten.flatMap(elemente);
    if (typeof knoten !== "object" || knoten === null || !("props" in knoten)) return [];
    const element = knoten as Element;
    return [element, ...elemente(element.props.children)];
  };

  it("Aufteilen: Jeder Teil schickt seine Wahl, ohne eigene die Vorgabe seines Darlehens, die Gebühr die des Kontos, Privates keine", () => {
    const parts: object[] = [];
    const z = {
      ...hook({ splitCandidates: [] }, ausgang, {
        ...mitDarlehen,
        directKinds: [{ value: "gebuehren", name: "Gebühren", label: "Gebühren (4970)", konten: { eingang: "4970", ausgang: "4970" } }],
      })(),
      splitKorrekturen: [],
      run: (work: () => unknown) => work(),
    } as unknown as Zuordnung;
    aufrufe.splitFn.mockImplementation(({ data }: { data: { parts: object[] } }) => parts.push(...data.parts));
    const formular = Aufteilen({ z }) as Element;
    zustand.zellen.length = 0;
    const rendern = () => {
      zustand.index = 0;
      return elemente((formular.type as (props: object) => unknown)(formular.props));
    };
    const zeile = (bauteil: unknown, i: number) => rendern().filter((e) => e.type === bauteil)[i]!.props;
    const ziel = (i: number, target: string) => (zeile(SplitTargetField, i).onChange as (target: string) => void)(target);
    const aendern = (i: number, patch: object) => (zeile(ZielFelder, i).update as (patch: object) => void)(patch);
    const hinzufuegen = () => (rendern().find((e) => e.props.children === "Teil hinzufügen")!.props.onClick as () => void)();

    hinzufuegen();
    hinzufuegen();
    ziel(0, "darlehen");
    aendern(0, { darlehen: rate("haus"), amount: "-6,00", kostenwahl: { kost1Id: "k3" } });
    aendern(1, { amount: "-1,00" });
    ziel(2, "darlehen");
    aendern(2, { kostenwahl: { kost1Id: "k3" } });
    aendern(2, { darlehen: rate("auto"), amount: "-2,00" });
    // Das Feld zeigt dieselbe Vorgabe, mit der gebucht wird
    const angezeigt = (i: number) => {
      const felder = elemente((ZielFelder as (props: object) => unknown)(zeile(ZielFelder, i))).find((e) => e.type === BankKostenstellenWahl)!.props;
      return { vorgabe: felder.vorgabe, wert: felder.wert };
    };
    ziel(3, "privat");
    expect(angezeigt(1)).toMatchObject({ vorgabe: { kost1Id: "konto" } });
    expect(angezeigt(3)).toEqual({ vorgabe: {}, wert: {} });
    aendern(3, { amount: "-1,00", kostenwahl: { kost2Id: "p1" } });
    (rendern()[0]!.props.onSubmit as (event: object) => void)({ preventDefault: () => {} });

    expect(parts).toEqual([
      expect.objectContaining({ kind: "darlehen", amount: -600, kost1Id: "k3", kost2Id: "p1" }),
      expect.objectContaining({ kind: "gebuehren", amount: -100, kost1Id: "konto", kost2Id: null }),
      expect.objectContaining({ kind: "darlehen", amount: -200, kost1Id: "k2", kost2Id: null }),
      expect.objectContaining({ kind: "privat", amount: -100, kost1Id: null, kost2Id: "p1" }),
    ]);
  });
});
