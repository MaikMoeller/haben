import type { UnvollstaendigHinweis } from "@haben/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, search, className }: { children: ReactNode; to: string; search?: Record<string, unknown>; className?: string }) => {
    const query = search
      ? new URLSearchParams(
          Object.entries(search)
            .filter(([, v]) => v !== undefined)
            .map(([k, v]) => [k, String(v)]),
        ).toString()
      : "";
    return createElement("a", { href: query ? `${to}?${query}` : to, className }, children);
  },
}));
import { BwaUnvollstaendig, ziel, zieleImBuendel } from "./BwaUnvollstaendig.tsx";

/* Wohin die Hinweise der BWA auf Unvollständiges führen (#1635) */
const april = { von: "2026-04-01", bis: "2026-04-30" } as const;

const hinweis = (
  art: UnvollstaendigHinweis["art"],
  link: UnvollstaendigHinweis["link"],
  extra: Partial<UnvollstaendigHinweis> = {},
): UnvollstaendigHinweis => ({
  art,
  ton: "info",
  anzahl: 2,
  link,
  ...extra,
});

describe("ziel", () => {
  it("offene Umsätze zählen über alle Konten und führen zu allen", () => {
    expect(ziel(hinweis("ausgaben", "/bank"), april)).toEqual({ to: "/bank", search: { konto: "alle" } });
    expect(ziel(hinweis("eingaenge", "/bank"), april)).toEqual({ to: "/bank", search: { konto: "alle" } });
  });

  it("ein Konto, das zu früh aufhört, führt zu ihm, mehrere zu allen", () => {
    const visa = { id: "k1", name: "Visa", bis: "2026-03-05" };
    expect(ziel(hinweis("konto", "/bank", { konten: [visa] }), april)).toEqual({ to: "/bank", search: { konto: "k1" } });
    expect(ziel(hinweis("konto", "/bank", { konten: [visa, { ...visa, id: "k2" }] }), april)).toEqual({ to: "/bank", search: { konto: "alle" } });
  });

  it("Belege führen zu den offenen des Zeitraums, Entwürfe zu den Rechnungen", () => {
    expect(ziel(hinweis("belege", "/belege"), april)).toEqual({
      to: "/belege",
      search: { status: "unvollstaendig", von: "2026-04-01", bis: "2026-04-30" },
    });
    expect(ziel(hinweis("rechnungsentwuerfe", "/rechnungen"), april)).toEqual({ to: "/rechnungen", search: undefined });
  });
});

describe("zieleImBuendel", () => {
  it("je Ziel nur ein Link, am ersten Hinweis; zeigen mehrere auf die Bank, zu allen Konten", () => {
    const visa = { id: "k1", name: "Visa", bis: "2026-03-05" };
    const buendel = [hinweis("ausgaben", "/bank"), hinweis("rechnungsentwuerfe", "/rechnungen"), hinweis("konto", "/bank", { konten: [visa] })];
    expect(zieleImBuendel(buendel, april)).toEqual([{ to: "/bank", search: { konto: "alle" } }, { to: "/rechnungen", search: undefined }, null]);
    // Nur das Konto: zu ihm
    expect(zieleImBuendel([hinweis("rechnungsentwuerfe", "/rechnungen"), hinweis("konto", "/bank", { konten: [visa] })], april)).toEqual([
      { to: "/rechnungen", search: undefined },
      { to: "/bank", search: { konto: "k1" } },
    ]);
    // Steht das Konto vorn, führt sein Link trotzdem zu allen, denn die offenen Umsätze dahinter zählen über alle
    expect(zieleImBuendel([hinweis("konto", "/bank", { konten: [visa] }), hinweis("eingaenge", "/bank")], april)).toEqual([
      { to: "/bank", search: { konto: "alle" } },
      null,
    ]);
  });
});

describe("BwaUnvollstaendig", () => {
  const zeitraum = { von: "2026-04-01", bis: "2026-04-30" };
  const html = (hinweise: UnvollstaendigHinweis[], rolle = "inhaber") => renderToStaticMarkup(createElement(BwaUnvollstaendig, { hinweise, zeitraum, rolle }));
  const visa = { id: "k1", name: "Visa", bis: "2026-04-10" };

  it("ein Hinweis allein hat seine Aktion als neutralen Knopf rechts (DESIGN.md, Hinweis mit Aktion)", () => {
    // Warnung und ruhiger Hinweis stehen je für sich: jeder mit Knopf, keiner mit btn-primary
    const seite = html([hinweis("konto", "/bank", { ton: "warn", konten: [visa] }), hinweis("belege", "/belege")]);
    expect(seite.match(/class="banner( banner-info)? banner-aktion"/g)).toHaveLength(2);
    expect(seite).toContain('<a href="/bank?konto=k1" class="btn btn-sm">Zur Bank</a></div>');
    expect(seite).toContain('<a href="/belege?status=unvollstaendig&amp;von=2026-04-01&amp;bis=2026-04-30" class="btn btn-sm">Zu den Belegen</a></div>');
    expect(seite).not.toContain("btn-primary");
  });

  it("im Bündel bleiben die Aktionen Links im Text", () => {
    const seite = html([hinweis("belege", "/belege"), hinweis("rechnungsentwuerfe", "/rechnungen")]);
    expect(seite).toContain('class="banner-list"');
    expect(seite).not.toContain("btn");
    expect(seite).not.toContain("banner-aktion");
    expect(seite).toContain('<a href="/belege?status=unvollstaendig&amp;von=2026-04-01&amp;bis=2026-04-30">Zu den Belegen</a></li>');
    expect(seite).toContain('<a href="/rechnungen">Zu den Rechnungen</a></li>');
  });

  it("ohne Recht auf die Seite kein Knopf: die Steuerberatung sieht die Bank nicht, die Belege schon", () => {
    const seite = html([hinweis("konto", "/bank", { ton: "warn", konten: [visa] }), hinweis("belege", "/belege")], "steuerberatung");
    expect(seite).not.toContain("Zur Bank");
    expect(seite).toContain('<div class="banner" role="status">');
    expect(seite).toContain('<a href="/belege?status=unvollstaendig&amp;von=2026-04-01&amp;bis=2026-04-30" class="btn btn-sm">Zu den Belegen</a>');
  });

  it("ein Hinweis allein trägt das Zeichen seines Tons: Warnung das Dreieck, ruhiger Hinweis das i", () => {
    const seite = html([hinweis("konto", "/bank", { ton: "warn", konten: [visa] }), hinweis("belege", "/belege")]);
    expect([...seite.matchAll(/data-icon="(\w+)"/g)].map((m) => m[1])).toEqual(["alert", "info"]);
  });

  it("im Bündel je Ziel ein Link, und nur zu Seiten, die die Rolle sieht", () => {
    const buendel = [hinweis("ausgaben", "/bank"), hinweis("eingaenge", "/bank"), hinweis("belege", "/belege")];
    expect(html(buendel).match(/href="\/bank\?konto=alle"/g)).toHaveLength(1);
    const steuerberatung = html(buendel, "steuerberatung");
    expect(steuerberatung).not.toContain("Zur Bank");
    expect(steuerberatung).toContain('<a href="/belege?status=unvollstaendig&amp;von=2026-04-01&amp;bis=2026-04-30">Zu den Belegen</a></li>');
  });
});
