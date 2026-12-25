import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { land } from "../../lib/land.ts";
import { Route } from "./pauschalen.tsx";

vi.mock("../../server/functions/pauschalen.ts", () => ({ getPauschalen: vi.fn(), createPauschaleFn: vi.fn(), reversePauschaleFn: vi.fn() }));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: () => vi.fn(),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useRouter: () => ({}),
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));
// Die Auswahlliste rendert ihre Einträge erst beim Öffnen; hier zählt, welche Arten sie bekommt
vi.mock("../../components/Select.tsx", () => ({
  Select: ({ options }: { options: { value: string; label: string }[] }) =>
    createElement(
      "ul",
      null,
      options.map((o) => createElement("li", { key: o.value }, `Auswahl: ${o.label}`)),
    ),
}));

// Ein vorhandener Eintrag von früher; alle Angaben erfunden
const wege = {
  id: "1",
  art: "entfernung",
  date: "2026-03-31",
  description: "Atelier Musterstadt",
  details: { tage: 15, km: 12 },
  amount: 6840,
  storniert: false,
  kost1: null,
};
const data = {
  year: 2026,
  today: "2026-10-03",
  entries: [wege],
  totals: { homeoffice: 0, fahrt: 0, verpflegung: 0, entfernung: 6840, arbeitszimmer: 0 },
  summe: { gezahlt: 6840, einkommenswirksam: 6840 },
  ausschluss: { betrag: 0, monate: [] },
  homeoffice: { tage: 0, maxTage: 210, proTag: 600 },
  kostenstellen: [],
  auslandsorte: [],
};

function seite(): string {
  vi.spyOn(Route, "useLoaderData").mockImplementation(() => data as unknown as ReturnType<typeof Route.useLoaderData>);
  vi.spyOn(Route, "useRouteContext").mockImplementation(() => ({ rechtsform: "einzelunternehmen" }) as unknown as ReturnType<typeof Route.useRouteContext>);
  return renderToStaticMarkup(createElement(Route.options.component!)).replace(/\u00a0/g, " ");
}

const deutsch = { ...land };
afterEach(() => {
  Object.assign(land, deutsch);
  vi.restoreAllMocks();
});

describe("Seite Pauschalen nach Land (#3957)", () => {
  it("zeigt in Deutschland Kurztext, Auswahl, Kachel und Einleitung wie bisher", () => {
    const html = seite();
    expect(html).toContain("0,30 € je km mit dem Auto");
    expect(html).toContain("Auswahl: Wege zur Betriebsstätte");
    expect(html).toContain('<div class="kpi-label">Wege zur Betriebsstätte</div>');
    expect(html).toContain("Homeoffice-Tage, Fahrten mit dem eigenen Auto, Wege zur Betriebsstätte und Verpflegung auf Geschäftsreisen");
  });

  it("nimmt den Kurztext der Kachel „Fahrten“ vom Kilometergeld des Landes", () => {
    land.kilometergeld = { ...land.kilometergeld, kurz: "0,77 je km im Testland" };
    const html = seite();
    expect(html).toContain("0,77 je km im Testland");
    expect(html).not.toContain("0,30 € je km mit dem Auto");
  });

  it("lässt ohne Entfernungspauschale Auswahl, Kachel und Erwähnung weg, vorhandene Einträge bleiben stornierbar", () => {
    land.entfernungspauschale = false;
    const html = seite();
    expect(html).not.toContain("Auswahl: Wege zur Betriebsstätte");
    expect(html).not.toContain('<div class="kpi-label">Wege zur Betriebsstätte</div>');
    expect(html).toContain("Homeoffice-Tage, Fahrten mit dem eigenen Auto und Verpflegung auf Geschäftsreisen");
    expect(html).toContain("Atelier Musterstadt");
    expect(html).toContain("Stornieren</button>");
  });
});
