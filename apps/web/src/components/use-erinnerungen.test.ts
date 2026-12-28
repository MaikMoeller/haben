import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ErinnerungsDaten } from "../lib/erinnerungen.ts";
import { useErinnerungen } from "./use-erinnerungen.ts";

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("../server/functions/zahlungserinnerung.ts", () => ({ getErinnerungen: vi.fn(), runErinnerungen: vi.fn() }));
vi.mock("./use-arbeit.ts", () => ({ useArbeit: () => ({ fortschritt: null, notice: null, arbeite: vi.fn(), anhalten: vi.fn() }) }));

const erinnerung = (id: string) => ({ id, number: id, customer: "Nordwerk", dueDate: "2026-09-15", open: 100_00, empfaenger: "a@example.com" });
const gescheitert = (id: string, unterbrochen: boolean) => ({ ...erinnerung(id), grund: "Grund", unterbrochen });

const gesehen: ReturnType<typeof useErinnerungen>[] = [];
function Probe({ daten }: { daten: ErinnerungsDaten }) {
  gesehen.push(useErinnerungen(daten));
  return null;
}

describe("Auswahl der Zahlungserinnerungen (#4064)", () => {
  it("wählt eine unterbrochene nicht vor, denn sie kann schon beim Kunden sein", () => {
    const daten = {
      bereit: [erinnerung("r1"), erinnerung("r2")],
      nichtGesendet: [gescheitert("r3", false), gescheitert("r4", true)],
      angehalten: [],
      mailBereit: true,
      frist: 10,
      tage: 7,
    } as unknown as ErinnerungsDaten;
    renderToStaticMarkup(createElement(Probe, { daten }));
    expect(gesehen[0]!.vorbereitet.auswahl.map((e) => e.id)).toEqual(["r1", "r2"]);
    expect(gesehen[0]!.gescheitert.auswahl.map((e) => e.id)).toEqual(["r3"]);
  });
});
