import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    params,
    search,
    className,
  }: {
    children: ReactNode;
    to: string;
    params?: Record<string, string>;
    search?: Record<string, unknown>;
    className?: string;
  }) => {
    const pfad = Object.entries(params ?? {}).reduce((p, [name, wert]) => p.replace(`$${name}`, wert), to);
    const suche = new URLSearchParams(Object.entries(search ?? {}).map(([k, v]) => [k, String(v)])).toString();
    return createElement("a", { href: suche ? `${pfad}?${suche}` : pfad, className }, children);
  },
}));
vi.mock("./-beleg-fenster.tsx", () => ({ BelegFenster: () => null }));
vi.mock("./-belege-auslesung.tsx", () => ({ BelegMarkierung: () => null }));

import { BelegTabelle } from "./-belege-tabelle.tsx";

const beleg = (extra: Record<string, unknown>) =>
  ({
    id: "b1",
    filename: "beleg.pdf",
    mimeType: "application/pdf",
    invoiceNumber: null,
    documentDate: "2026-12-17",
    category: null,
    splitCount: 0,
    ownAccount: null,
    gross: 0,
    status: "neu",
    extractionStatus: "fertig",
    cancelledOn: null,
    lockedAt: null,
    uploadedAt: "2026-12-17T10:00:00.000Z",
    recurringDocumentId: null,
    extractedBy: null,
    zahlung: null,
    keinBeleg: false,
    abgelegtAm: null,
    inVorlage: false,
    kursMonat: null,
    supplierName: "Vermieter",
    ...extra,
  }) as never;

const zeichne = (doc: unknown) =>
  renderToStaticMarkup(
    createElement(BelegTabelle, {
      belege: [doc] as never,
      dir: "ab",
      kontenrahmen: "SKR03",
      auslesung: null,
      rolle: "inhaber",
    }),
  );

describe("BelegTabelle: Termin-Belege aus einem Dauerbeleg (#3399)", () => {
  it("nennt beim Termin-Beleg „angelegt“ statt „hochgeladen“", () => {
    const seite = zeichne(beleg({ recurringDocumentId: "vorlage-1" }));
    expect(seite).toContain("angelegt 17.12.");
    expect(seite).not.toContain("hochgeladen");
  });

  it("ein hochgeladenes Original bleibt „hochgeladen“", () => {
    const seite = zeichne(beleg({}));
    expect(seite).toContain("hochgeladen 17.12.");
    expect(seite).not.toContain("angelegt");
  });
});
