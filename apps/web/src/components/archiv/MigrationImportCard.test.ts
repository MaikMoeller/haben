import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => createElement("a", { href: to }, children),
  useRouter: () => ({ invalidate: async () => {} }),
}));
vi.mock(import("@tanstack/react-start"), async (original) => ({ ...(await original()), useServerFn: ((fn: unknown) => fn) as never }));
vi.mock("../../server/functions/archive.ts", () => ({
  cancelAccountableImport: vi.fn(),
  getAccountableStatus: vi.fn(),
  importAccountableExport: vi.fn(),
  startLexofficeImport: vi.fn(),
  startSevdeskImport: vi.fn(),
}));
vi.mock("./migration-quellen.ts", () => ({ SOURCES: { lexoffice: { importHelp: "" } } }));
vi.mock("../../server/functions/fastbill.ts", () => ({ startFastbillImport: vi.fn() }));
vi.mock("../../server/functions/moco.ts", () => ({ startMocoImport: vi.fn() }));
vi.mock("../../server/functions/papierkram.ts", () => ({ startPapierkramImport: vi.fn() }));
vi.mock("../../server/functions/umzug-status.ts", () => ({ getImportStatus: vi.fn() }));

import { ImportCard } from "./MigrationImportCard.tsx";
import type { ImportRow } from "./migration-quellen.ts";

type Progress = NonNullable<ImportRow["progress"]>;

/** Sichtbarer Text der Karte nach einem fertigen Abruf */
function karte(zahlen: Partial<Progress>): string {
  const progress: Progress = { phase: "fertig", contacts: 0, contactsLinked: 0, listed: 0, imported: 0, skipped: 0, files: 0, failed: [], ...zahlen };
  const initial = { id: "lauf", status: "fertig", progress, error: null, finishedAt: new Date(0), updatedAt: new Date(0) } as unknown as ImportRow;
  return renderToStaticMarkup(createElement(ImportCard, { source: "lexoffice", connected: true, initial })).replace(/<[^>]+>/g, "");
}

describe("Zahlen der Importkarte (#4639)", () => {
  it("zählt nachgeladene Belege als übernommen", () => {
    expect(karte({ listed: 13, skipped: 11, nachgeladen: 2 })).toContain("übernommen13 / 13");
  });

  it("zählt ohne Nachgeladene neue und schon vorhandene", () => {
    expect(karte({ listed: 5, imported: 2, skipped: 2 })).toContain("übernommen4 / 5");
  });
});
