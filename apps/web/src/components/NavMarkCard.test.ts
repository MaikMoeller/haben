import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { NavMarkCard } from "./NavMarkCard.tsx";

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({}) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => vi.fn() }));
vi.mock("../server/functions/company.ts", () => ({ saveNavMarkSetting: vi.fn() }));
vi.mock("../lib/produktname.ts", () => ({
  produktname: () => "Studio Nord",
  marke: () => ({ produktname: "Studio Nord", symbol: "/symbol.svg", dunkel: "/schriftzug.svg" }),
}));

it("zeigt in der Vorschau dieselbe Marke wie die Navigation und lässt das Firmenlogo vorgehen", () => {
  const vorschau = (logo: boolean) => renderToStaticMarkup(createElement(NavMarkCard, { color: null, logo, logoSha256: "1234" }));
  const standard = vorschau(false);
  expect(standard).toContain("Marke der Instanz");
  expect(standard).toContain('src="/symbol.svg"');
  expect(standard).toContain('src="/schriftzug.svg"');
  expect(standard).not.toContain("„H“ in der Farbe des Themes");
  const gewaehlt = vorschau(true);
  expect(gewaehlt).toContain('src="/api/logo?v=1234"');
  expect(gewaehlt).not.toContain('src="/symbol.svg"');
  expect(gewaehlt).toContain("Studio Nord");
});
