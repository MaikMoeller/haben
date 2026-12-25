import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { kostenstellenSuche } from "../lib/kostenstellen-auswahl.ts";

const felder = vi.hoisted(() => [] as { name?: string; min?: string; max?: string }[]);
vi.mock("./DatumFeld.tsx", () => ({
  DatumFeld: (p: { name?: string; min?: string; max?: string }) => {
    felder.push(p);
    return null;
  },
}));
import { FreierZeitraum } from "./FreierZeitraum.tsx";

it("nimmt im Formular nur Tage an, die die Adresse der Seite auch annimmt (#3669)", () => {
  renderToStaticMarkup(createElement(FreierZeitraum, { zeitraum: { von: "2026-01-01", bis: "2026-12-31" }, onChange: () => {} }));
  const erlaubt = (feld: string, tag: string) => {
    const { min, max } = felder.find((f) => f.name === feld)!;
    return (!min || tag >= min) && (!max || tag <= max);
  };
  for (const [von, bis] of [
    ["1999-01-01", "2026-12-31"],
    ["2026-01-01", "2101-01-01"],
  ] as const) {
    const imFormular = erlaubt("von", von) && erlaubt("bis", bis);
    const inDerAdresse = kostenstellenSuche.safeParse({ jahr: 2026, zeitraum: "frei", von, bis }).success;
    expect({ von, bis, imFormular }).toEqual({ von, bis, imFormular: inDerAdresse });
  }
});
