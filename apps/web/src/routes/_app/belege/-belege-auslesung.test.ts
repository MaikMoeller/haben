import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { QueueOverview } from "./-auslesung-aktiv.ts";
import { type Auslesung, AuslesungLeiste } from "./-belege-auslesung.tsx";

vi.mock("../../../server/functions/documents.ts", () => ({ pauseExtraction: vi.fn(), reextractDocuments: vi.fn() }));

const queue: QueueOverview = { waiting: 0, running: 0, failed: 0, retrying: 0, nextRetryAt: null, paused: false };

const html = (failed: number, failedIds: string[]) =>
  renderToStaticMarkup(
    createElement(AuslesungLeiste, {
      queue: { ...queue, failed },
      a: { markierbar: failedIds, marked: new Set(), failedIds, busy: false, notice: null } as unknown as Auslesung,
    }),
  );

describe("Leiste der Warteschlange: Belege ohne Auslesung (#3219)", () => {
  it.each([
    [1, ["a"]],
    [2, ["a", "b"]],
  ])("%i: Zähler und Knopf nennen sie „nicht ausgelesen“", (failed, ids) => {
    const markup = html(failed, ids);
    expect(markup).toContain(` · ${failed} nicht ausgelesen<`);
    expect(markup).toContain(">Nicht ausgelesene erneut auslesen</button>");
    expect(markup.toLowerCase()).not.toContain("fehlgeschlagen");
  });
});
