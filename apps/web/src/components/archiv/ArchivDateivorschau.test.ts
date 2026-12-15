import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ArchivDateivorschau } from "./ArchivDateivorschau.tsx";

vi.mock("../../server/functions/belegseiten.ts", () => ({ getBelegSeiten: vi.fn(), getBelegSeitentext: vi.fn(), sucheImBeleg: vi.fn() }));
// „Öffnen“ kommt erst im Browser in die Leiste (`createToolbar`); hier steht es mit derselben Adresse hinter der Ansicht
vi.mock("../Belegansicht.tsx", async (original) => {
  const echt = await original<typeof import("../Belegansicht.tsx")>();
  const { createElement: element, Fragment } = await import("react");
  return {
    ...echt,
    Belegansicht: (props: Parameters<typeof echt.Belegansicht>[0]) =>
      element(Fragment, null, element(echt.Belegansicht, props), element(echt.Oeffnen, { oeffnen: props.oeffnen, eng: false })),
  };
});

const html = (mimeType: string, filename: string) =>
  renderToStaticMarkup(createElement(ArchivDateivorschau, { datei: { id: "a1", filename, mimeType }, src: "/api/altbeleg/a1", archiv: "altbeleg" }));

describe("Dateivorschau im Archiv (#2597)", () => {
  it.each([
    ["image/jpeg", "beleg.jpg"],
    ["image/png", "beleg.png"],
  ])("zeigt %s in der Belegansicht, „Öffnen“ führt zur Archivdatei", (mimeType, filename) => {
    const bild = html(mimeType, filename);
    expect(bild).toContain('<div class="beleg-ansicht">');
    expect(bild).toMatch(/<a class="btn btn-sm btn-ghost" href="\/api\/altbeleg\/a1" target="_blank" rel="noopener noreferrer">.*Öffnen/);
    expect(bild).not.toContain("<iframe");
  });

  it("verwendet für PDFs die Belegansicht und für XML den Sandbox-Rahmen", () => {
    const pdf = html("application/pdf", "beleg.pdf");
    expect(pdf).toContain('<div class="beleg-ansicht-flaeche"></div>');
    expect(pdf).toContain('href="/api/altbeleg/a1"');
    expect(pdf).not.toContain("<iframe");
    expect(html("application/xml", "beleg.xml")).toContain('<iframe class="doc-preview" src="/api/altbeleg/a1" title="Datei beleg.xml" sandbox=""');
  });
});
