import { createElement, isValidElement, type ComponentType, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  data: {} as Record<string, unknown>,
  context: { rechtsform: "einzelunternehmen" },
  initial: null as { nextDate: string; startDate: string | null; anchorDay?: number } | null,
  sichtcheck: null as ((file: File | null) => Promise<{ id: string; name: string }[]>) | null,
  Formular: null as unknown as ComponentType<{ initial: { nextDate: string; startDate: string | null; anchorDay?: number } }>,
}));

vi.mock("../../../server/functions/dauerbelege.ts", () => ({
  getDauerbelegForm: vi.fn(),
  pruefeVorlagegrundlagen: vi.fn(),
  saveDauerbeleg: vi.fn(),
}));
// Das Formular selbst prüft DauerbelegForm.test.ts; hier zählt, was neu.tsx ihm vorbelegt
vi.mock("../../../components/DauerbelegForm.tsx", () => {
  const DauerbelegForm: ComponentType<{
    initial: { nextDate: string; startDate: string | null; anchorDay?: number };
    sichtcheck?: (file: File | null) => Promise<{ id: string; name: string }[]>;
  }> = (props) => {
    state.initial = props.initial;
    state.sichtcheck = props.sichtcheck ?? null;
    return createElement("div", null, "Formular");
  };
  state.Formular = DauerbelegForm;
  return { DAUERBELEG_FORM_ID: "dauerbeleg-form", DauerbelegForm };
});
vi.mock("../../../lib/use-action.ts", () => ({
  useAction: () => ({ busy: false, notice: null, run: async () => true, setNotice: () => {} }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useLoaderData: () => state.data,
    useRouteContext: () => state.context,
  }),
  useNavigate: () => async () => {},
  Link: ({ children, to }: { children: ReactNode; to: string }) => createElement("a", { href: to }, children),
}));

import { Route } from "./neu.tsx";
import { pruefeVorlagegrundlagen } from "../../../server/functions/dauerbelege.ts";

/* Vorbelegung im Formular „Neuer Dauerbeleg“: Vertragsbeginn trägt den ersten Termin (#3274) */

const render = () => renderToStaticMarkup(createElement((Route as unknown as { options: { component: ComponentType } }).options.component));

/** Sucht das Formular-Element im Baum, mit seinem React-Schlüssel (`key` steht nicht in den Props) */
function formularElement(node: ReactNode): ReactElement | null {
  if (Array.isArray(node)) {
    for (const teil of node) {
      const treffer = formularElement(teil);
      if (treffer) return treffer;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  if (node.type === state.Formular) return node;
  return formularElement((node.props as { children?: ReactNode }).children);
}

describe("Neuer Dauerbeleg: Vertragsbeginn ist mit dem ersten Termin vorbelegt (#3274)", () => {
  beforeEach(() => {
    state.initial = null;
    state.data = { suppliers: [], categories: [], kleinunternehmer: false, today: "2026-09-15" };
  });

  it("belegt Vertragsbeginn und ersten Termin mit dem ersten Tag des nächsten Monats vor", () => {
    render();
    expect(state.initial?.nextDate).toBe("2026-10-01");
    expect(state.initial?.startDate).toBe("2026-10-01");
    // Der Ankertag einer neuen Vorlage ist der Tag des ersten Termins (#3390)
    expect(state.initial?.anchorDay).toBe(1);
  });

  it("übernimmt über den Jahreswechsel dasselbe Datum in den Vertragsbeginn", () => {
    state.data = { suppliers: [], categories: [], kleinunternehmer: false, today: "2026-12-15" };
    render();
    expect(state.initial?.nextDate).toBe("2027-01-01");
    expect(state.initial?.startDate).toBe("2027-01-01");
  });
});

describe("Neuer Dauerbeleg: Schlüssel am Formular folgt dem Beleg (#3298)", () => {
  const Seite = (Route as unknown as { options: { component: () => ReactNode } }).options.component;
  const daten = (belegId: string | null) => ({
    suppliers: [],
    categories: [],
    kleinunternehmer: false,
    today: "2026-12-16",
    vorlage: belegId
      ? {
          belegId,
          datei: { href: `/api/beleg/${belegId}?download`, name: "vertrag.pdf", groesse: "2 KB" },
          initial: { nextDate: "2027-01-01", startDate: "2027-01-01" },
        }
      : null,
  });

  it("setzt die Beleg-Kennung als Schlüssel, ohne Beleg „neu“ — ein Wechsel der Vorlage liest die Werte neu", () => {
    const a = "0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e";
    const b = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
    state.data = daten(a);
    expect(formularElement(Seite())?.key).toBe(a);
    state.data = daten(b);
    expect(formularElement(Seite())?.key).toBe(b);
    state.data = daten(null);
    expect(formularElement(Seite())?.key).toBe("neu");
  });
});

describe("Neuer Dauerbeleg: Sichtcheck vor dem Sperren (#3386)", () => {
  const belegId = "0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e";
  const pruefe = pruefeVorlagegrundlagen as unknown as ReturnType<typeof vi.fn>;
  const seite = (vorlage: unknown) => ({
    suppliers: [],
    categories: [],
    kleinunternehmer: false,
    today: "2026-12-16",
    vorlage,
  });

  beforeEach(() => {
    pruefe.mockReset();
    state.sichtcheck = null;
  });

  it("fragt beim Weg „Dauerbeleg aus Beleg anlegen“ über die Beleg-Kennung, nicht über eine Datei", async () => {
    const treffer = [{ id: belegId, name: "Hafen Immobilien" }];
    pruefe.mockResolvedValue({ treffer });
    state.data = seite({
      belegId,
      datei: { href: `/api/beleg/${belegId}?download`, name: "vertrag.pdf", groesse: "2 KB" },
      initial: { nextDate: "2027-01-01", startDate: "2027-01-01" },
    });
    render();
    const ergebnis = await state.sichtcheck?.(null);
    expect(pruefe).toHaveBeenCalledTimes(1);
    const form = (pruefe.mock.calls[0]![0] as { data: FormData }).data;
    expect(form.get("beleg")).toBe(belegId);
    expect(form.get("datei")).toBeNull();
    expect(ergebnis).toEqual(treffer);
  });

  it("fragt beim Upload über die gewählte Datei und ohne beides nicht", async () => {
    pruefe.mockResolvedValue({ treffer: [] });
    state.data = seite(null);
    render();
    const datei = new File(["%PDF-1.4\n%%EOF\n"], "abschlagsplan.pdf", { type: "application/pdf" });
    await state.sichtcheck?.(datei);
    const form = (pruefe.mock.calls[0]![0] as { data: FormData }).data;
    const gesendet = form.get("datei") as File | null;
    expect(gesendet?.name).toBe("abschlagsplan.pdf");
    expect(gesendet?.size).toBe(datei.size);
    expect(form.get("beleg")).toBeNull();
    expect(await state.sichtcheck?.(null)).toEqual([]);
    expect(pruefe).toHaveBeenCalledTimes(1);
  });
});
