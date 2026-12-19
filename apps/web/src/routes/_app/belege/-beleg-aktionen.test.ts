import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { BelegFormApi } from "./-beleg-aktionen.tsx";

// GbR (#2540): Privat bezahlt verlangt einen Gesellschafter; im Dialog „Beleg buchen?“ bleibt „Buchen“ gesperrt, bis
// einer gewählt ist. Der Knopf im Seitenkopf muss den Dialog trotzdem öffnen, sonst ließe sich der Gesellschafter nicht wählen.
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => {}, useRouter: () => ({ invalidate: async () => {} }) }));
vi.mock("@tanstack/react-start", () => {
  const kette: unknown = new Proxy(() => kette, { get: () => kette, apply: () => kette });
  return { createServerFn: kette, createMiddleware: kette, useServerFn: () => async () => ({}) };
});

// Die Server-Funktionen lesen beim Import die Umgebung; im Testteil der CI ohne Datenbank fehlt sie
const platzhalter = {
  DATABASE_URL: "postgres://unused@localhost/unused",
  BETTER_AUTH_SECRET: "x".repeat(32),
  BETTER_AUTH_URL: "http://localhost:3000",
  HABEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
};
for (const [name, wert] of Object.entries(platzhalter)) process.env[name] ??= wert;
const { useBelegFormApi } = await import("./-beleg-aktionen.tsx");

const dokument = { activeElement: null, addEventListener: () => {}, removeEventListener: () => {} };
vi.stubGlobal("document", dokument);
vi.stubGlobal("window", { event: undefined, document: dokument, addEventListener: () => {}, removeEventListener: () => {} });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const container = {
  nodeType: 1,
  nodeName: "DIV",
  tagName: "DIV",
  namespaceURI: "http://www.w3.org/1999/xhtml",
  addEventListener: () => {},
  removeEventListener: () => {},
  ownerDocument: { addEventListener: () => {}, removeEventListener: () => {} },
} as unknown as HTMLElement;

let api: { current: BelegFormApi | null };
let pruefen: Parameters<typeof useBelegFormApi>[1];
let aktionen: Parameters<typeof useBelegFormApi>[2];
function Probe() {
  useBelegFormApi(api, pruefen, aktionen);
  return null;
}

it("öffnet den Dialog auch, während der Gesellschafter im Dialog noch fehlt", async () => {
  const setConfirming = vi.fn();
  api = { current: null };
  pruefen = { pruefen: () => true } as unknown as Parameters<typeof useBelegFormApi>[1];
  aktionen = {
    setConfirming,
    setConfirmingDelete: vi.fn(),
    onReextract: vi.fn(),
    buchenGesperrt: true,
    setAblegenOffen: vi.fn(),
    zuruecknehmenNow: vi.fn(),
  } as unknown as Parameters<typeof useBelegFormApi>[2];
  const root = createRoot(container);
  await act(async () => root.render(createElement(Probe)));
  act(() => api.current!.book());
  expect(setConfirming).toHaveBeenCalledWith(true);
  await act(async () => root.unmount());
});
