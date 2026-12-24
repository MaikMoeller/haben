import type { UnvollstaendigHinweis } from "@haben/core";
import { describe, expect, it } from "vitest";
import { ziel } from "./bwa-unvollstaendig.ts";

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
