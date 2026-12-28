import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const bereiche = vi.hoisted(() => ({ ausgeblendet: [] as string[] }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, params }: { children?: ReactNode; to: string; params?: { id: string } }) =>
    createElement("a", { href: to.replace("$id", params?.id ?? "") }, children),
  useRouter: () => ({ invalidate: async () => {} }),
  useNavigate: () => async () => {},
  useRouteContext: () => bereiche,
}));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("../server/functions/weiterberechnung.ts", () => ({
  removeRecharge: vi.fn(),
  saveRecharge: vi.fn(),
  getRechargeChoices: vi.fn(),
  getOpenRecharges: vi.fn(),
  billRechargesFn: vi.fn(),
}));

import { BelegWeiterberechnung } from "./BelegWeiterberechnung.tsx";
import { InvoiceRecharges } from "./InvoiceRecharges.tsx";

type Props = Parameters<typeof BelegWeiterberechnung>[0];

/* Karte „Weiterberechnung an Kunden“ am Beleg und „Enthaltene Weiterberechnungen“ an der Rechnung (#1519) */

const zeile = (felder: Record<string, unknown> = {}) => ({
  id: "w1",
  documentId: "b1",
  contactId: "k1",
  contactName: "Nordwerk Software GmbH",
  description: "Access Point",
  quantity: 5_000,
  unit: "Stk.",
  costCents: 50_000,
  unitPriceCents: 12_000,
  invoiceId: null,
  invoiceNumber: null,
  invoiceStatus: null,
  supplierName: "Netzbedarf Vogel GmbH",
  documentNumber: "NV-118",
  documentDate: "2026-12-18",
  ...felder,
});

function karte(weiterberechnung: Record<string, unknown> | null, { inhaber = true, klick = 0, storniert = false } = {}): string {
  const data = {
    document: { id: "b1" },
    positionen: [{ description: "Access Points" }],
    cancellation: storniert ? { postingDate: "2026-12-28" } : null,
    weiterberechnung: weiterberechnung && { cost: 100_000, recharges: [], fromReplaced: [], ...weiterberechnung },
  } as unknown as Props["data"];
  return renderToStaticMarkup(createElement(BelegWeiterberechnung, { data, inhaber, klick })).replaceAll("\u00a0", " ");
}

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("Weiterberechnung am Beleg (#1519)", () => {
  beforeEach(() => {
    bereiche.ausgeblendet = [];
  });

  it("steht nur da, wenn es etwas zu zeigen gibt oder das Menü sie öffnet", () => {
    expect(karte(null)).toBe("");
    expect(karte({})).toBe("");
    const offen = karte({}, { klick: 1 });
    expect(offen).toContain('aria-label="An Kunden weiterberechnen"');
    // Bezeichnung der einzigen Position und der ganze freie Aufwand sind vorbelegt
    expect(offen).toContain('value="Access Points"');
    expect(offen.match(/value="1\.000,00"/g)).toHaveLength(2);
  });

  it("zeigt Kunde, Kostenanteil und Verkaufspreis der ganzen Menge; Offenes lässt sich abrechnen, ändern und entfernen", () => {
    const html = karte({ recharges: [zeile()] });
    expect(text(html)).toContain("0,00 € von 1.000,00 € Kosten weiterberechnet, 500,00 € noch abzurechnen, 500,00 € frei.");
    expect(text(html)).toMatch(/Nordwerk Software GmbH · 5 Stk\. Access Point Kostenanteil 500,00 € · Verkaufspreis 600,00 € netto/);
    for (const knopf of ["Abrechnen", "Weiteren Teil weiterberechnen"]) expect(html).toContain(`>${knopf}</button>`);
    // Ändern und Entfernen stehen im Menü der Zeile
    expect(html).toContain('aria-label="Aktionen für 5 Stk. Access Point an Nordwerk Software GmbH"');
  });

  it("nennt Abgerechnetes mit seiner Rechnung, ohne Knöpfe; einen Entwurf sieht die Steuerberatung ohne Link", () => {
    const recharges = [
      zeile({ invoiceId: "r1", invoiceNumber: "2026-004", invoiceStatus: "final" }),
      zeile({ id: "w2", invoiceId: "r2", invoiceStatus: "draft" }),
    ];
    const inhaber = karte({ recharges });
    expect(text(inhaber)).toContain("Vollständig weiterberechnet.");
    expect(inhaber).toContain('<a href="/rechnungen/r1">Rechnung 2026-004</a>');
    expect(inhaber).toContain('<a href="/rechnungen/r2">Rechnungsentwurf</a>');
    expect(text(inhaber)).toMatch(/Rechnung 2026-004 : zum Ändern die Rechnung stornieren Abgerechnet/);
    expect(text(inhaber)).toMatch(/Rechnungsentwurf : zum Ändern den Entwurf löschen Entwurf/);
    expect(inhaber).not.toContain("<button");
    const steuerberatung = karte({ recharges }, { inhaber: false });
    expect(steuerberatung).toContain('<a href="/rechnungen/r1">Rechnung 2026-004</a>');
    expect(steuerberatung).not.toContain("/rechnungen/r2");
    expect(steuerberatung).toContain("Rechnungsentwurf");
    expect(steuerberatung).not.toContain("zum Ändern");
  });

  it("nur der Inhaber hat Knöpfe, ohne „Rechnungen schreiben“ keine zum Abrechnen und Anlegen", () => {
    expect(karte({ recharges: [zeile()] }, { inhaber: false })).not.toContain("<button");
    bereiche.ausgeblendet = ["rechnungserstellung"];
    const html = karte({ recharges: [zeile()] });
    expect(html).not.toContain(">Abrechnen</button>");
    expect(html).not.toContain("Weiteren Teil weiterberechnen");
    expect(html).toContain("Aktionen für 5 Stk. Access Point");
  });

  it("am stornierten Beleg ist Offenes entfallen und nur noch zu entfernen", () => {
    const html = karte({ cost: null, recharges: [zeile()] }, { storniert: true });
    expect(text(html)).toContain("Der Beleg ist storniert: Offenes entfällt, Abgerechnetes bleibt auf der Rechnung.");
    expect(html).toContain("Entfallen");
    expect(html).toContain(">Entfernen</button>");
    expect(html).not.toContain(">Abrechnen</button>");
    expect(html).not.toContain("Aktionen für");
  });

  it("die Neuerfassung nennt, was aus dem stornierten Beleg schon auf einer Rechnung steht", () => {
    const html = karte({ fromReplaced: [zeile({ invoiceId: "r1", invoiceNumber: "2026-004", invoiceStatus: "final" })] });
    expect(text(html)).toContain("5 Stk. Access Point an Nordwerk Software GmbH ( Rechnung 2026-004 )");
    expect(html).toContain('<a href="/rechnungen/r1">Rechnung 2026-004</a>');
  });

  it("als Anlagegut oder ganz privat neu erfasst, heißt der gebuchte Beleg nicht storniert", () => {
    const html = karte({ cost: null, fromReplaced: [zeile({ invoiceId: "r1", invoiceNumber: "2026-004", invoiceStatus: "final" })] });
    expect(html).not.toContain("Der Beleg ist storniert");
    expect(text(html)).toContain("Dieser Beleg hat keinen Aufwand, der sich weiterberechnen lässt.");
  });
});

describe("Enthaltene Weiterberechnungen an der Rechnung (#1519)", () => {
  const rechnung = (recharges: unknown[]) =>
    renderToStaticMarkup(createElement(InvoiceRecharges, { recharges: recharges as Parameters<typeof InvoiceRecharges>[0]["recharges"] })).replaceAll(
      "\u00a0",
      " ",
    );

  it("verlinkt den Beleg mit Lieferant und Nummer, ohne Weiterberechnung steht nichts da", () => {
    expect(rechnung([])).toBe("");
    const html = rechnung([zeile()]);
    expect(html).toContain('<a href="/belege/b1">Netzbedarf Vogel GmbH, NV-118</a>');
    expect(text(html)).toMatch(/vom 18\.12\.2026 Kostenanteil 500,00 € · Verkaufspreis 600,00 € netto/);
  });

  it("sagt nur am Entwurf, wie sich ein Posten zurücknehmen lässt", () => {
    expect(rechnung([zeile({ invoiceId: "r1", invoiceStatus: "draft" })])).toContain("Zum Zurücknehmen den Entwurf löschen");
    expect(rechnung([zeile({ invoiceId: "r1", invoiceStatus: "final" })])).not.toContain("Zum Zurücknehmen");
  });
});
