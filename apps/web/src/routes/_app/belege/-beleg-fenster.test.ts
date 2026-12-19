import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Nur die Angaben im Fenster: Dialog, Vorschau und Laden der Details sind hier nicht Thema
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));
vi.mock("../../../components/DokumentVorschau.tsx", () => ({
  DokumentFenster: ({ children }: { children: ReactNode }) => createElement("div", null, children),
  useVorschauDaten: () => ({ daten: null, fehler: null }),
}));
vi.mock("../../../components/BelegVorschau.tsx", () => ({ BelegVorschau: () => null }));
vi.mock("../../../server/functions/documents.ts", () => ({ getDocumentDetail: () => undefined }));

import { BelegFenster } from "./-beleg-fenster.tsx";

const beleg = (recurringDocumentId: string | null) =>
  ({
    id: "b1",
    filename: "miete.pdf",
    mimeType: "application/pdf",
    invoiceNumber: null,
    documentDate: "2026-12-01",
    category: null,
    splitCount: 0,
    ownAccount: null,
    gross: 95000,
    status: "neu",
    extractionStatus: "fertig",
    cancelledOn: null,
    lockedAt: null,
    uploadedAt: "2026-12-03T10:00:00.000Z",
    recurringDocumentId,
    extractedBy: null,
    zahlung: null,
    keinBeleg: false,
    abgelegtAm: null,
    inVorlage: false,
    kursMonat: null,
    supplierName: "Vermieter",
  }) as never;

const zeichne = (doc: unknown) =>
  renderToStaticMarkup(
    createElement(BelegFenster, {
      belege: [doc] as never,
      fenster: { offen: "b1" } as never,
      kontenrahmen: "SKR03",
      rolle: "inhaber",
    }),
  );

describe("BelegFenster: Termin-Belege aus einem Dauerbeleg (#3399)", () => {
  it("nennt beim Termin-Beleg „angelegt“ statt „hochgeladen“", () => {
    const html = zeichne(beleg("8c1f6a0e-1111-4222-8333-944455556666"));
    expect(html).toContain("angelegt 03.12.");
    expect(html).not.toContain("hochgeladen");
  });

  it("ein hochgeladenes Original bleibt „hochgeladen“", () => {
    expect(zeichne(beleg(null))).toContain("hochgeladen 03.12.");
  });
});
