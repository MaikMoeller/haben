import type { ReactElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";

// Zahlungsziel aus den Firmendaten im Dialog „Neuen Kunden anlegen“ (#2585): React nachgestellt, der Effekt läuft von Hand

const haken = vi.hoisted(() => ({
  tage: undefined as number | undefined,
  effekt: (() => undefined) as () => (() => void) | undefined,
  anfragen: [] as { resolve: (wert: { firmenZahlungsziel: number }) => void; reject: (grund: Error) => void }[],
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: () => [haken.tage, (wert: number | undefined) => (haken.tage = wert)],
  useEffect: (effekt: typeof haken.effekt) => (haken.effekt = effekt),
}));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: async () => {} }) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("../server/functions/company.ts", () => ({
  getKontaktVorgaben: () => new Promise((resolve, reject) => haken.anfragen.push({ resolve, reject })),
}));
vi.mock("./ContactForm.tsx", () => ({ ContactForm: () => null }));
vi.mock("./FormDialog.tsx", () => ({ FormDialog: () => null }));

const { NewContactDialog } = await import("./NewContactDialog.tsx");
// Ohne großen Anfangsbuchstaben: Die Haken sind nachgestellt, der Aufruf ist hier keiner von React
const dialog = NewContactDialog;

/** Zahlungsziel, das das Formular im geöffneten Dialog zeigt */
function gezeigt() {
  const element = dialog({ rolle: "kunde", name: "Muster", onSaved: () => {}, onPickExisting: () => {}, onClose: () => {} });
  const { children } = element.props as { children: ReactElement<{ firmenZahlungsziel?: number }> };
  return children.props.firmenZahlungsziel;
}

/** Öffnet den Dialog; gibt zurück, was beim Schließen läuft */
function oeffnen() {
  gezeigt();
  return haken.effekt();
}
const angekommen = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  haken.tage = undefined;
  haken.anfragen.length = 0;
});

it("zeigt beim erneuten Öffnen kein altes Zahlungsziel, auch wenn das Laden fehlschlägt", async () => {
  const schliessen = oeffnen();
  haken.anfragen[0]!.resolve({ firmenZahlungsziel: 14 });
  await angekommen();
  expect(gezeigt()).toBe(14);
  schliessen?.();
  // Schon beim ersten Zeichnen, bevor der Effekt läuft
  expect(gezeigt()).toBeUndefined();
  haken.effekt();
  haken.anfragen[1]!.reject(new Error("offline"));
  await angekommen();
  expect(gezeigt()).toBeUndefined();
});

it("eine verspätete Antwort aus einer früheren Öffnung überschreibt den neuen Wert nicht", async () => {
  oeffnen()?.();
  oeffnen();
  haken.anfragen[1]!.resolve({ firmenZahlungsziel: 30 });
  await angekommen();
  haken.anfragen[0]!.resolve({ firmenZahlungsziel: 14 });
  await angekommen();
  expect(gezeigt()).toBe(30);
});
