import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PaletteSection } from "../lib/befehlspalette.ts";
import { PaletteListbox } from "./PaletteListbox.tsx";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));

function render(sections: PaletteSection[]): string {
  return renderToStaticMarkup(
    createElement(PaletteListbox, {
      baseId: "test",
      listboxId: "test-listbox",
      sections,
      loading: false,
      query: "",
      onNavigate: () => undefined,
      safeActive: 0,
      optionRefs: { current: new Map() },
      onHover: () => undefined,
      onSelect: () => undefined,
    }),
  );
}

describe("Schnellsuche: eigene Seite in neuem Tab (#3141)", () => {
  const seite = (externalTarget: "_blank" | "_self"): PaletteSection => ({
    id: "seiten",
    label: "Seiten",
    items: [
      {
        id: "page-seite-1",
        kind: "page",
        title: "Bestellungen",
        meta: "Eigene Seiten",
        icon: externalTarget === "_blank" ? "external" : "link",
        page: { key: "seite-1", label: "Bestellungen", group: "Eigene Seiten", icon: "external", to: "https://lager.example/", externalTarget },
      },
    ],
  });

  it("nennt dem Screenreader den neuen Tab, sichtbar bleibt der Name", () => {
    const html = render([seite("_blank")]);
    expect(html).toContain("Bestellungen");
    expect(html).toContain('class="visually-hidden"> (öffnet in neuem Tab)');
  });

  it("lässt den Zusatz bei einer Seite im gleichen Tab weg", () => {
    expect(render([seite("_self")])).not.toContain("öffnet in neuem Tab");
  });
});

describe("Schnellsuche: Termin-Beleg aus einem Dauerbeleg (#3399)", () => {
  const belege = (recurringDocumentId: string | null): PaletteSection => ({
    id: "belege",
    label: "Belege",
    items: [
      {
        id: "document-d1",
        kind: "document",
        title: "Vermieter",
        meta: "",
        icon: "receipt",
        to: "/belege/$id",
        entityId: "d1",
        document: {
          id: "d1",
          supplierName: "Vermieter",
          invoiceNumber: "",
          filename: "miete.pdf",
          documentDate: "2026-12-01",
          gross: 95000,
          currency: "EUR",
          status: "neu",
          extractionStatus: "fertig",
          cancelled: false,
          cancelledOn: null,
          lockedAt: null,
          uploadedAt: new Date("2026-12-03T10:00:00.000Z"),
          recurringDocumentId,
          fundstelle: null,
        },
      },
    ],
  });

  it("nennt den angelegten Termin-Beleg nicht „hochgeladen“", () => {
    const html = render([belege("8c1f6a0e-1111-4222-8333-944455556666")]);
    expect(html).toContain("angelegt 03.12.");
    expect(html).not.toContain("hochgeladen");
  });

  it("ein hochgeladener Beleg bleibt „hochgeladen“", () => {
    expect(render([belege(null)])).toContain("hochgeladen 03.12.");
  });
});
