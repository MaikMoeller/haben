import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { angemeldeteKuerzel } from "../lib/tastenkuerzel.ts";

/*
 * Einen Vorschlag direkt in der Zeile bestätigen (#1631), ohne Browser wie BankBestaetigen.test.ts: React führt jeden Effekt
 * sofort aus, `useState` merkt sich, was gesetzt wurde. Fokus und Buchung im Browser prüft e2e/bank-bestaetigen.spec.ts.
 */
const lage = vi.hoisted(() => ({
  aufraeumen: [] as (() => void)[],
  gesetzt: [] as unknown[],
  gebucht: [] as unknown[],
  meldungen: [] as unknown[],
  count: 1,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useRef: <T>(wert: T) => ({ current: wert }),
  useState: <T>(wert: T) => [wert, (neu: unknown) => lage.gesetzt.push(neu)],
  useEffect: (effekt: () => undefined | (() => void)) => {
    const ende = effekt();
    if (ende) lage.aufraeumen.push(ende);
  },
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ invalidate: async () => {} }),
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: () => async (eingabe: unknown) => {
    lage.gebucht.push(eingabe);
    return { ok: true, count: lage.count };
  },
}));
vi.mock("../server/functions/bank-bestaetigen.ts", () => ({ confirmProposalsFn: {} }));
vi.mock("../lib/use-action.ts", () => ({
  useAction: () => ({ busy: false, notice: null, setNotice: (m: unknown) => lage.meldungen.push(m), run: (arbeit: () => Promise<unknown>) => arbeit() }),
}));
vi.mock("../routes/_app/-bank-zuordnung-aufrufe.ts", () => ({ useZuordnungsAufrufe: () => ({}) }));
vi.mock("./NoticeBanner.tsx", () => ({ NoticeBanner: () => null }));
vi.mock("./ConfirmDialog.tsx", () => ({ INPUT_SELECTOR: "input", isDialogOpen: () => false }));

class Attrappe {
  constructor(
    readonly id = "",
    readonly art = "",
  ) {}
  closest(selektor: string) {
    return this.art && selektor.split(", ").includes(this.art) ? this : null;
  }
}
const hoerer: ((event: KeyboardEvent) => void)[] = [];
vi.stubGlobal("Element", Attrappe);
vi.stubGlobal("window", {
  addEventListener: (_art: string, fn: (event: KeyboardEvent) => void) => hoerer.push(fn),
  removeEventListener: (_art: string, fn: (event: KeyboardEvent) => void) => hoerer.splice(hoerer.indexOf(fn), 1),
});

const { useBestaetigen, useEnterBestaetigt, UmsatzStatus, ZeileBestaetigen } = await import("./BankBestaetigen.tsx");
const { useEnterOrdnetZu } = await import("../routes/_app/-bank-zuordnung-zustand.ts");
type Bestaetigen = ReturnType<typeof useBestaetigen>;
const mit = (markierbar: string[], bestaetige = vi.fn(), busy = false) => ({ markierbar, bestaetige, busy }) as unknown as Bestaetigen;
const texte = () => angemeldeteKuerzel.lesen().flatMap((abschnitt) => abschnitt.kuerzel.map((k) => k.text));

function enter(id: string, repeat = false, art = "") {
  const event = {
    key: "Enter",
    repeat,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: new Attrappe(id, art),
    defaultPrevented: false,
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  for (const fn of [...hoerer]) fn(event as unknown as KeyboardEvent);
  return event;
}

beforeEach(() => {
  lage.gesetzt.length = lage.gebucht.length = lage.meldungen.length = 0;
  lage.count = 1;
});
afterEach(() => {
  for (const ende of lage.aufraeumen.splice(0)) ende();
});

describe("Enter in der Bankliste (#1631)", () => {
  it("bestätigt den Vorschlag des gewählten Umsatzes, wenn seine Zeile den Fokus hat", () => {
    const bestaetige = vi.fn();
    useEnterBestaetigt(mit(["a7", "b9"], bestaetige), "a7");
    expect(texte()).toHaveLength(1);
    expect(enter("tx-a7").defaultPrevented).toBe(true);
    expect(bestaetige).toHaveBeenCalledExactlyOnceWith("a7", { rollen: true });
  });

  it("wählt einen anderen Umsatz erst aus: Enter bleibt dort der Link", () => {
    const bestaetige = vi.fn();
    useEnterBestaetigt(mit(["a7", "b9"], bestaetige), "a7");
    expect(enter("tx-b9").defaultPrevented).toBe(false);
    expect(enter("").defaultPrevented).toBe(false);
    expect(bestaetige).not.toHaveBeenCalled();
  });

  it("bucht mit gehaltener Taste nicht: Das erste Enter hat den Umsatz gerade erst gewählt", () => {
    const bestaetige = vi.fn();
    useEnterBestaetigt(mit(["a7"], bestaetige), "a7");
    expect(enter("tx-a7", true).defaultPrevented).toBe(true);
    expect(bestaetige).not.toHaveBeenCalled();
  });

  it("bucht nicht ein zweites Mal, solange eine Buchung läuft", () => {
    const bestaetige = vi.fn();
    useEnterBestaetigt(mit(["a7"], bestaetige, true), "a7");
    expect(enter("tx-a7").defaultPrevented).toBe(true);
    expect(bestaetige).not.toHaveBeenCalled();
  });

  it("ordnet auch im Panel mit gehaltener Taste nicht zu: Sie kommt vom Bestätigen in der Liste", () => {
    const click = vi.fn();
    useEnterOrdnetZu({ current: { click } as unknown as HTMLButtonElement });
    expect(enter("", true).defaultPrevented).toBe(true);
    expect(click).not.toHaveBeenCalled();
    enter("");
    expect(click).toHaveBeenCalledOnce();
  });

  it("ordnet im Panel nicht zu, solange der Fokus nach dem letzten Vorschlag auf der Meldung steht", () => {
    const click = vi.fn();
    useEnterOrdnetZu({ current: { click } as unknown as HTMLButtonElement });
    expect(enter("", false, ".banner[tabindex]").defaultPrevented).toBe(false);
    expect(click).not.toHaveBeenCalled();
  });

  it("steht nicht in der Übersicht, wenn der gewählte Umsatz keinen bestätigbaren Vorschlag hat", () => {
    useEnterBestaetigt(mit(["b9"]), "a7");
    useEnterBestaetigt(mit(["b9"]), undefined);
    expect(texte()).toEqual([]);
  });
});

describe("Knopf in der Zeile (#1631)", () => {
  const knopf = (id: string, b: Bestaetigen) => renderToStaticMarkup(createElement(ZeileBestaetigen, { id, b, label: "Erika Beispiel", text: "Erlöse 19 %" }));

  it("nennt Umsatz und Vorschlag und fehlt ohne bestätigbaren Vorschlag", () => {
    expect(knopf("a7", mit(["a7"]))).toContain('aria-label="Bestätigen: Erika Beispiel, Erlöse 19 %"');
    expect(knopf("b9", mit(["a7"]))).toBe("");
  });

  /** Klickt den Knopf ohne Browser: sein `onClick` aus dem gerenderten Element */
  function klick(b: Bestaetigen, detail: number) {
    const huelle = ZeileBestaetigen({ id: "a7", b, label: "Erika Beispiel", text: "Erlöse 19 %" }) as {
      props: { children: { props: Record<string, unknown> } };
    };
    (huelle.props.children.props.onClick as (e: { detail: number }) => void)({ detail });
  }

  it("behält den Fokus, solange eine Buchung läuft, und bucht dann nicht: Sonst träfe das nächste Enter „Zuordnen“ im Panel", () => {
    const bestaetige = vi.fn();
    const html = knopf("a7", mit(["a7"], bestaetige, true));
    expect(html).toContain('aria-disabled="true"');
    expect(html).not.toMatch(/ disabled/);
    klick(mit(["a7"], bestaetige, true), 1);
    expect(bestaetige).not.toHaveBeenCalled();
  });

  it("nimmt den zweiten Klick eines Doppelklicks nicht an: Der nächste Haken rückt unter den Zeiger", () => {
    const bestaetige = vi.fn();
    klick(mit(["a7"], bestaetige), 2);
    expect(bestaetige).not.toHaveBeenCalled();
    klick(mit(["a7"], bestaetige), 1);
    expect(bestaetige).toHaveBeenLastCalledWith("a7", { rollen: false });
    klick(mit(["a7"], bestaetige), 0);
    expect(bestaetige).toHaveBeenLastCalledWith("a7", { rollen: true });
  });
});

describe("Einen Umsatz bestätigen (#1631)", () => {
  const umsaetze = ["a7", "b9", "c3"].map((id) => ({ id, bestaetigung: { text: "Erlöse 19 %" } }));

  it("bucht nur diesen Umsatz und lässt die anderen Markierungen stehen", async () => {
    await useBestaetigen(umsaetze).bestaetige("b9", { rollen: true });
    expect(lage.gebucht).toEqual([{ data: { transactionIds: ["b9"] } }]);
    // Mit der Markierung vorher aufgerufen: Nur der gebuchte Umsatz fällt heraus
    const nachher = lage.gesetzt.reduce<unknown>((stand, neu) => (typeof neu === "function" ? neu(stand) : neu), new Set(["a7", "b9"]));
    expect(nachher).toEqual(new Set(["a7"]));
    expect(lage.meldungen).toEqual([{ tone: "ok", text: "Ein Umsatz bestätigt und gebucht.", ruhig: true }]);
  });
});

describe("Dieselbe Zeile noch einmal (#1631)", () => {
  it("nimmt die gebuchte Zeile nicht noch einmal an, solange die alte Liste dasteht", async () => {
    const b = useBestaetigen([{ id: "a7", bestaetigung: { text: "Erlöse 19 %" } }]);
    await b.bestaetige("a7", { rollen: true });
    await b.bestaetige("a7", { rollen: true });
    expect(lage.gebucht).toHaveLength(1);
  });
});

describe("Vorschlag an einem aufgeteilten Umsatz (#1631)", () => {
  const status = (amount: number, open: number) =>
    renderToStaticMarkup(
      createElement(UmsatzStatus, { tx: { amount, open, hint: "vorschlag", suggestion: null, automatisch: false, bestaetigung: { text: "Beleg ER-7" } } }),
    );

  it("nennt den Rest, den das Bestätigen bucht, wenn ein Teil schon zugeordnet ist", () => {
    expect(status(-100_00, -40_00).replace(/\s/g, " ")).toContain("noch 40,00 € offen");
  });

  it("sagt an einem ganz offenen Umsatz nichts dazu", () => {
    expect(status(-100_00, -100_00)).not.toContain("offen");
  });
});
