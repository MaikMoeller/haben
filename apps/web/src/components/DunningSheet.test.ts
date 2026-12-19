import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_DESIGN } from "@haben/core";
import { describe, expect, it, vi } from "vitest";

// Nur was das Blatt der Mahnung an den Server gibt und was darüber steht: Server-Funktionen und Blatt bleiben draußen
const rendered: { input: { design: object }; note: ReactElement; revision: string | null; previewing?: boolean }[] = [];
vi.mock("../server/functions/dunning.ts", () => ({ renderDunningPreview: () => undefined }));
vi.mock("../server/functions/logo.ts", () => ({ saveLetterheadDesign: () => undefined }));
vi.mock("./RenderedSheet.tsx", () => ({
  RenderedSheet: (props: (typeof rendered)[number]) => {
    rendered.push(props);
    return null;
  },
}));

const { DunningSheet } = await import("./DunningSheet.tsx");

describe("Blatt der Mahnung in der Vorschau", () => {
  it("setzt das Blatt mit den ungespeicherten Änderungen samt Probe der Schrift und nennt die Probe darüber", () => {
    const draft = { sheetInput: { accent: "#1D4E89", font: "lora" }, preview: { font: "lora" }, design: DEFAULT_DESIGN };
    const input = { invoiceId: "r1", level: 1 } as unknown as Parameters<typeof DunningSheet>[0]["input"];
    renderToStaticMarkup(createElement(DunningSheet, { input, logo: null, claim: [], draft: draft as unknown as Parameters<typeof DunningSheet>[0]["draft"] }));
    const sheet = rendered.at(-1)!;
    expect(sheet.input.design).toEqual({ accent: "#1D4E89", font: "lora" });
    expect(renderToStaticMarkup(sheet.note)).toContain("Probe: Lora.");
    // Während der Probe setzt das Blatt auch auf einem langsamen Rechner selbst neu
    expect(sheet.previewing).toBe(true);
  });

  it("setzt nach dem Speichern neu, auch wenn die Änderungen wieder leer sind wie vorher", () => {
    const input = { invoiceId: "r1", level: 1 } as unknown as Parameters<typeof DunningSheet>[0]["input"];
    const revisionOf = (design: object, open = 119_000) => {
      const draft = { sheetInput: {}, preview: null, design } as unknown as Parameters<typeof DunningSheet>[0]["draft"];
      renderToStaticMarkup(createElement(DunningSheet, { input, logo: "logo", claim: [open], draft }));
      return rendered.at(-1)!.revision;
    };
    expect(revisionOf(DEFAULT_DESIGN)).not.toBe(revisionOf({ ...DEFAULT_DESIGN, font: "lora" }));
    // Ebenso, wenn der Server inzwischen eine andere Forderung kennt
    expect(revisionOf(DEFAULT_DESIGN)).not.toBe(revisionOf(DEFAULT_DESIGN, 114_000));
  });
});
