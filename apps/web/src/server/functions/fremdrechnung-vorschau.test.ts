import { describe, expect, it, vi } from "vitest";

// Die Serverfunktion ohne Start-Laufzeit: Validator und Handler werden direkt aufgerufen
vi.mock("@tanstack/react-start", () => {
  const fn = () => {
    const schritte: { pruefe: (data: unknown) => unknown } = { pruefe: (data) => data };
    const kette = {
      middleware: () => kette,
      validator(pruefe: (data: unknown) => unknown) {
        schritte.pruefe = pruefe;
        return kette;
      },
      handler: (h: (arg: { data: unknown }) => unknown) => async (arg: { data: unknown }) => h({ data: schritte.pruefe(arg.data) }),
    };
    return kette;
  };
  return { createServerFn: fn };
});
vi.mock("../middleware.ts", () => ({ authMiddleware: {}, readMiddleware: {} }));

describe("„So wird gebucht“ beim Übernehmen: die Datei nur einmal (#3743)", () => {
  it("fragt nach der Datei, wenn der Server sie unter der Kennung nicht hat", async () => {
    const { previewForeignAdoption } = await import("./fremdrechnung.ts");
    const form = new FormData();
    form.set("vorschau", JSON.stringify({ art: "rechnung", angaben: {}, datei: "unbekannt" }));
    expect(await (previewForeignAdoption as unknown as (arg: { data: unknown }) => Promise<unknown>)({ data: form })).toEqual({ dateiFehlt: true });
  });
});
