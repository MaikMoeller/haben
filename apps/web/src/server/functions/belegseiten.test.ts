import { expect, it, vi } from "vitest";
import { belegSeitenAngaben, belegSeitentext, belegSuche } from "../modules/belege/index.ts";
import { getBelegSeiten, getBelegSeitentext, sucheImBeleg } from "./belegseiten.ts";

// Der Test führt die registrierten Handler aus und ersetzt die HTTP-Laufzeit.
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    middleware: () => ({
      validator: () => ({ handler: (handler: unknown) => handler }),
    }),
  }),
}));
vi.mock("../middleware.ts", () => ({ readMiddleware: {} }));
vi.mock("../modules/belege/index.ts", () => ({
  belegFundstellen: vi.fn(),
  belegSeitenAngaben: vi.fn(() => ({ ok: false, grund: "unlesbar" })),
  belegSeitentext: vi.fn(),
  belegSuche: vi.fn(),
}));

it.each(["inhaber", "steuerberatung"] as const)("reicht Archivquelle und Sitzungsrolle %s an die PDF-Leser und die Suche weiter", async (rolle) => {
  const id = "25970000-0000-4000-8000-000000000001";
  const aufruf = {
    data: { id, archiv: "auftrag" as const, seite: 2, text: "Summe" },
    context: { user: { id: "nutzer-2597", role: rolle } },
  };

  await getBelegSeiten(aufruf);
  await getBelegSeitentext(aufruf);
  await sucheImBeleg(aufruf);

  const archiv = { quelle: "auftrag", rolle };
  expect(belegSeitenAngaben).toHaveBeenLastCalledWith("nutzer-2597", id, archiv);
  expect(belegSeitentext).toHaveBeenLastCalledWith("nutzer-2597", id, 2, archiv);
  expect(belegSuche).toHaveBeenLastCalledWith("nutzer-2597", id, "Summe", archiv);
});

it("sucht ohne Archivquelle in der Belegablage", async () => {
  const id = "25970000-0000-4000-8000-000000000002";
  const aufruf = { data: { id, text: "Summe" }, context: { user: { id: "nutzer-2597", role: "inhaber" as const } } };
  await sucheImBeleg(aufruf);
  expect(belegSuche).toHaveBeenLastCalledWith("nutzer-2597", id, "Summe", undefined);
});
