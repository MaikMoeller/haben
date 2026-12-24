import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Data } from "../../../components/jahreserklaerung/typen.ts";
import { EuerSection } from "./-jahr-teile.tsx";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));
vi.mock("./-jahr-senden.tsx", () => ({ FORM_LABEL: {}, SubmitPanel: () => null }));
vi.mock("../../../server/functions/annual.ts", () => ({ saveAnnualFigures: vi.fn() }));
vi.mock("../../../server/functions/assets.ts", () => ({ bookDepreciationFn: vi.fn() }));
vi.mock("../../../components/jahreserklaerung/ErklaerteZeilen.tsx", () => ({ ErklaerteZeilen: () => null }));
vi.mock("../../../components/jahreserklaerung/EuerTabelle.tsx", () => ({ EuerTabelle: () => null }));
vi.mock("../../../components/AfaBuchen.tsx", () => ({
  useAfaBuchen: (stand: { jahr: number }) => ({ titel: `AfA ${stand.jahr} buchen`, busy: false, notice: null, oeffnen: () => {}, rueckfrage: null }),
}));

/*
 * Der Knopf „AfA ‹Jahr› buchen“ steht nur am Fehler, wenn sich das Jahr jetzt buchen lässt (`afaBuchen.buchbar`); sonst
 * bleibt der Link zu den Anlagen. Die Rückfrage selbst prüfen AfaBuchen.test.ts und afa-buchen-stand.test.ts.
 */

const fehler = {
  tone: "fehler",
  text: "Für eine Anlage ist die AfA bzw. Privatnutzung des Jahres noch nicht gebucht.",
  link: "/anlagen",
  aktion: "afa-buchen",
};
const html = (buchbar: boolean) =>
  renderToStaticMarkup(
    createElement(EuerSection, {
      data: {
        year: 2025,
        euer: {
          issues: [fehler],
          afaBuchen: { jahr: 2025, anlagen: 1, summe: 600_000, restbuchwert: 0, fahrzeuge: [], buchbar },
          erklaert: [],
          submitted: null,
          anlagen: [],
        },
      } as unknown as Data,
      gewaehlt: undefined,
      onWahl: () => {},
    }),
  );

describe("EuerSection: Knopf am AfA-Fehler (#2884)", () => {
  it("zeigt den Knopf nur, wenn sich das Jahr buchen lässt, sonst den Link zu den Anlagen", () => {
    expect(html(true)).toContain(">AfA 2025 buchen</button>");
    expect(html(false)).not.toContain("buchen</button>");
    expect(html(false)).toContain("<a>Zu den Anlagen</a>");
  });
});
