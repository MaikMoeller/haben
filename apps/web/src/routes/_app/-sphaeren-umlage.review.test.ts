import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

/* Review #3681: Vorschau und gesendete Eingabe der Umlage, Beträge von Hand gerechnet */
const h = vi.hoisted(() => ({ zustand: [] as unknown[], dialog: null as null | Record<string, unknown>, gesendet: vi.fn(async () => {}) }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  const echterZustand = react.useState;
  return { ...react, useState: (start: unknown) => (h.zustand.length ? [h.zustand.shift(), () => {}] : echterZustand(start)) };
});
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: async () => {} }) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => h.gesendet }));
vi.mock("../../server/functions/journal.ts", () => ({ bucheUmlageFn: {} }));
vi.mock("../../lib/use-action.ts", () => ({ useAction: () => ({ run: (f: () => unknown) => f(), busy: false, notice: null }) }));
vi.mock("../../components/NoticeBanner.tsx", () => ({ NoticeBanner: () => null }));
vi.mock("../../components/ConfirmDialog.tsx", () => ({
  ConfirmDialog: (props: Record<string, unknown>) => {
    h.dialog = props;
    return null;
  },
}));
import { SphaerenUmlage } from "./-sphaeren-umlage.tsx";

const kosten = (id: string, betrag: number) => ({ id, betrag, konto: "4900", kost1: "9", kost2: null, text: id, tag: "2025-11-02" });
const daten = {
  datum: "2026-06-30",
  kosten: [kosten("a", 1), kosten("b", 1), kosten("c", -20000), kosten("d", 50000)],
  ziele: [
    { code: "1", name: "Ideell", sphaere: "ideell" as const },
    { code: "11", name: "Ideell 2", sphaere: "ideell" as const },
    { code: "3", name: "Zweck", sphaere: "zweckbetrieb" as const },
  ],
};
function zeigen(ids: string[], werte: [string, string][]) {
  h.zustand = [ids, new Map(werte), true];
  h.dialog = null;
  return renderToStaticMarkup(createElement(SphaerenUmlage, { daten }));
}
const fakten = () => (h.dialog!.facts as { label: string; value: string }[]).map((f) => [f.label, f.value.replaceAll("\u00a0", " ")]);
beforeEach(() => h.gesendet.mockClear());

it("summiert die Vorschau je Zielsphäre aus den je Zeile gerundeten Beträgen", () => {
  // Je 1 Cent zu 40/60: der Cent geht beide Male an 60 % (Zweckbetrieb). Summe zuerst gerundet wären es 1/1.
  zeigen(
    ["a", "b"],
    [
      ["1", "40"],
      ["3", "60"],
    ],
  );
  expect(fakten()).toEqual([
    ["Entlastung Sammelposten", "0,02 €"],
    ["Ideeller Bereich", "0,00 €"],
    ["Zweckbetrieb", "0,02 €"],
  ]);
  // 500 € − 200 € = 300 €: 20 % + 50 % ideell = 210 €, 30 % = 90 €
  zeigen(
    ["c", "d"],
    [
      ["1", "20"],
      ["11", "50"],
      ["3", "30"],
    ],
  );
  expect(fakten()).toEqual([
    ["Entlastung Sammelposten", "300,00 €"],
    ["Ideeller Bereich", "210,00 €"],
    ["Zweckbetrieb", "90,00 €"],
  ]);
});

it("sendet Zeilen, Datum und Anteile in Hundertstelprozent", async () => {
  zeigen(
    ["d"],
    [
      ["1", "33,33"],
      ["3", "66,67"],
    ],
  );
  (h.dialog!.onConfirm as () => void)();
  await Promise.resolve();
  expect(h.gesendet).toHaveBeenCalledExactlyOnceWith({
    data: {
      ids: ["d"],
      datum: "2026-06-30",
      ziele: [
        { code: "1", punkte: 3333 },
        { code: "3", punkte: 6667 },
      ],
    },
  });
});

it("gibt den Dialog erst bei genau 100 % und nur mit Anteilen über 0 % frei", () => {
  const faelle: [string, string][] = [
    ["40", "59,99"],
    ["40", "60,01"],
    ["40", "abc"],
    // Summe 100 %, aber ein Ziel ohne Anteil
    ["100", "0"],
  ];
  for (const [erster, zweiter] of faelle) {
    const html = zeigen(
      ["d"],
      [
        ["1", erster],
        ["3", zweiter],
      ],
    );
    expect(h.dialog).toBeNull();
    expect(html).toMatch(/<button[^>]*disabled/);
  }
});
