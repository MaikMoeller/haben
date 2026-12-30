import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";

/* #4423: Im Änderungsprotokoll steht jede Person unter ihrer Konto-ID, nicht unter ihrer E-Mail-Adresse. */

const M = vi.hoisted(() => ({
  setArchiveSearch: vi.fn(),
  setMindestbestand: vi.fn(),
  setLiquiditaetLohn: vi.fn(),
  setLiquiditaetZahlungsverhalten: vi.fn(),
  setRuecklageSatz: vi.fn(),
}));

// createServerFn liefert hier den Handler selbst
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const fn = { middleware: () => fn, validator: () => fn, handler: (h: unknown) => h };
    return fn;
  },
}));
vi.mock("../middleware.ts", () => ({ authMiddleware: {}, readMiddleware: {} }));
vi.mock("../modules/stammdaten/index.ts", async (original) => ({ ...(await original<object>()), ...M }));

import { saveLiquiditaetLohn, saveLiquiditaetZahlungsverhalten, saveMindestbestand, saveRuecklageSatz } from "./liquiditaet.ts";
import { saveArchiveSearch } from "./search.ts";

afterEach(() => {
  vi.clearAllMocks();
});

it.each([
  { name: "Suche im Altbestand", speichern: saveArchiveSearch, setzen: M.setArchiveSearch, data: { enabled: true }, wert: true },
  { name: "Mindestbestand", speichern: saveMindestbestand, setzen: M.setMindestbestand, data: { mindestbestand: 500_000 }, wert: 500_000 },
  { name: "Lohn", speichern: saveLiquiditaetLohn, setzen: M.setLiquiditaetLohn, data: { lohn: true }, wert: true },
  {
    name: "Zahlungsverhalten",
    speichern: saveLiquiditaetZahlungsverhalten,
    setzen: M.setLiquiditaetZahlungsverhalten,
    data: { zahlungsverhalten: true },
    wert: true,
  },
  { name: "Rücklagesatz", speichern: saveRuecklageSatz, setzen: M.setRuecklageSatz, data: { satz: 3_000 }, wert: 3_000 },
])("$name: schreibt die Änderung der Konto-ID zu", async ({ speichern, setzen, data, wert }) => {
  await (speichern as unknown as (args: object) => Promise<void>)({ data, context: { user: { id: "konto-1", email: "max@firma.example" } } });
  expect(setzen).toHaveBeenCalledExactlyOnceWith("konto-1", wert);
});

it("keine Server Function und keine Route liest die E-Mail-Adresse des angemeldeten Kontos aus dem Kontext", () => {
  const src = fileURLToPath(new URL("../..", import.meta.url));
  const treffer = ["server/functions", "routes"].flatMap((ordner) =>
    readdirSync(join(src, ordner), { recursive: true, encoding: "utf8" })
      .filter((datei) => /\.tsx?$/.test(datei) && !/\.test\.tsx?$/.test(datei))
      .filter((datei) => /\b(context|session|current)\??\.user\??\.email\b/.test(readFileSync(join(src, ordner, datei), "utf8")))
      .map((datei) => join(ordner, datei)),
  );
  expect(treffer, "Als Akteur gehört context.user.id ins Änderungsprotokoll").toEqual([]);
});
