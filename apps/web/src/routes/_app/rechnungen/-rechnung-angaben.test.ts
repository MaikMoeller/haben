import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/* Angaben einer Abschlagsrechnung (#3861): Ist sie ganz zurückgenommen, gibt es nichts abzurechnen */

const leer = vi.hoisted(() => () => null);
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: string }) => createElement("a", null, children) }));
vi.mock("../../../lib/use-bereich.ts", () => ({ useBereichAktiv: () => true }));
vi.mock("../../../components/ArchiveStatus.tsx", () => ({ LockedAndArchived: leer }));
vi.mock("../../../components/Ledger.tsx", () => ({ BuchungLinks: leer }));

const { RechnungAngaben } = await import("./-rechnung-angaben.tsx");

function angaben(abziehbar: boolean) {
  const invoice = {
    id: "a1",
    kind: "rechnung",
    variant: "abschlag",
    buyer: { name: "Muster GmbH" },
    issueDate: "2026-09-01",
    dueDate: "2026-09-15",
    net: 100_000,
    tax: 19_000,
    gross: 119_000,
    currency: "EUR",
    priceMode: "netto",
    format: "zugferd",
    taxTreatment: "regulaer",
  };
  const data = { invoice, corrects: null, correctedBy: [], buchungen: [], deducts: [], deductedIn: [], abziehbar };
  return renderToStaticMarkup(createElement(RechnungAngaben, { data, cancelled: undefined } as unknown as Parameters<typeof RechnungAngaben>[0]));
}

describe("Schlussrechnung an der Abschlagsrechnung", () => {
  it("lässt sich erstellen, solange etwas abzuziehen bleibt", () => {
    expect(angaben(true)).toContain("Schlussrechnung erstellen");
  });
  it("wird nach voller Rücknahme nicht mehr angeboten", () => {
    expect(angaben(false)).not.toContain("Schlussrechnung erstellen");
  });
});
