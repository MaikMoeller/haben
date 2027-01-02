import { beforeEach, expect, it, vi } from "vitest";

const { takeOver } = vi.hoisted(() => ({ takeOver: vi.fn(async () => ({ created: 1 })) }));
vi.mock("@tanstack/react-start", () => {
  type Schema = { parse: (data: unknown) => unknown };
  const handler = (schema?: Schema) => (run: (arg: unknown) => unknown) => (arg: { data: unknown }) =>
    run({ ...arg, data: schema ? schema.parse(arg.data) : arg.data });
  return { createServerFn: () => ({ middleware: () => ({ validator: (schema: Schema) => ({ handler: handler(schema) }), handler: handler() }) }) };
});
vi.mock("../middleware.ts", () => ({ authMiddleware: {} }));
vi.mock("../modules/archiv/index.ts", () => ({ previewSevdeskAssets: vi.fn(), takeOverSevdeskAssets: takeOver }));

beforeEach(() => takeOver.mockClear());

/** Ohne die Prüfsumme der Vorschau prüft das Modul nicht, ob sich die Liste seither geändert hat (#3629) */
it("gibt die Prüfsumme der gezeigten Liste an die Übernahme weiter und verlangt sie", async () => {
  const { takeOverSevdeskAssetList } = await import("./sevdesk-anlagen.ts");
  const call = takeOverSevdeskAssetList as unknown as (arg: unknown) => Promise<unknown>;
  const context = { user: { id: "konto-1" } };
  const listHash = "a".repeat(64);
  const data = { stichtag: "2026-01-01", opStichtag: "2025-12-31", picks: [{ sevId: "ID_1", kind: null }] };
  await call({ data: { ...data, listHash }, context });
  expect(takeOver).toHaveBeenCalledWith("konto-1", "2026-01-01", data.picks, "2025-12-31", listHash);
  await expect((async () => call({ data, context }))()).rejects.toThrow();
});
