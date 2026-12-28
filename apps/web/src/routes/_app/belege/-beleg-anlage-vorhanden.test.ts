import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: ReactNode }) => createElement("a", null, children) }));

const { VorhandeneAnlage } = await import("./-beleg-anlage-vorhanden.tsx");

/* Der Hinweis zur vorhandenen Anlage (#3938). Die Steuerberatung sieht auch einen Entwurf gesperrt, gebucht ist er damit nicht. */
it.each([
  [false, "Die Positionen erhöhen die Anschaffungskosten von"],
  [true, "Die Positionen haben die Anschaffungskosten von"],
])("gesperrtes Feld, gebucht %s", (gebucht, text) => {
  const vorhandene = [{ id: "a", name: "Automat", acquisitionDate: "2025-07-10", cost: 360_000 }];
  const anlage = { key: "1", assetId: "a", name: "Automat" } as never;
  const html = renderToStaticMarkup(createElement(VorhandeneAnlage, { anlage, vorhandene, readOnly: true, gebucht, onChange: () => {} }));
  expect(html).toContain(text);
  expect(html.includes("erhöht.")).toBe(gebucht);
});
