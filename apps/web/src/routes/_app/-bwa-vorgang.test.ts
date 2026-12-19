import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Link als <a>, mit Ziel, Parametern, Suche und Anker in href (wie Ledger.test.ts)
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    params,
    search,
    hash,
  }: {
    children: ReactNode;
    to: string;
    params?: { id?: string; konto?: string };
    search?: Record<string, string>;
    hash?: string;
  }) =>
    createElement(
      "a",
      {
        href: `${to.replace("$id", params?.id ?? "").replace("$konto", params?.konto ?? "")}${search ? `?${new URLSearchParams(search)}` : ""}${hash ? `#${hash}` : ""}`,
      },
      children,
    ),
}));
import type { BwaVorgang } from "../../server/modules/auswertungen/index.ts";
import { BwaVorgangLink } from "./-bwa-vorgang.tsx";

const vorgang = (v: Partial<BwaVorgang>): BwaVorgang => ({
  datum: "2026-03-05",
  betrag: 11_900,
  buchungId: "j1",
  konto: null,
  buchungsdatum: "2026-03-05",
  sourceType: "invoice",
  sourceId: "q1",
  rechnungId: null,
  belegId: null,
  text: "",
  anlage: null,
  ...v,
});
const html = (v: BwaVorgang, rolle = "inhaber") => renderToStaticMarkup(createElement(BwaVorgangLink, { v, rolle }));

describe("Vorgang einer BWA-Zeile führt zu Rechnung, Beleg oder Buchung (#2270, #1635)", () => {
  it("Rechnung und Beleg: Link mit „Rechnung …“ bzw. „Beleg …“, auch für die Steuerberatung", () => {
    expect(html(vorgang({ rechnungId: "11111111-2222-4333-8444-555555555555", text: "RE-2026-0001 · Nordwerk GmbH" }))).toBe(
      '<a href="/rechnungen/11111111-2222-4333-8444-555555555555">Rechnung RE-2026-0001 · Nordwerk GmbH</a>',
    );
    expect(html(vorgang({ sourceType: "document", belegId: "66666666-7777-4888-9999-000000000000", text: "Codewerk GmbH (L-1)" }), "steuerberatung")).toBe(
      '<a href="/belege/66666666-7777-4888-9999-000000000000">Beleg Codewerk GmbH (L-1)</a>',
    );
  });

  it("Ohne Rechnung und Beleg: zur markierten Buchung im Kontenblatt, an ihrem Tag", () => {
    expect(html(vorgang({ sourceType: "allocation", konto: "1780", buchungsdatum: "2026-04-10" }))).toBe(
      '<a href="/konten/1780?von=2026-04-10&amp;bis=2026-04-10#buchung-j1">Bank · Konto\u00a01780</a>',
    );
  });

  it("Ohne Konto: nur die Herkunft; mit Konto auch für die Steuerberatung ins Kontenblatt", () => {
    expect(html(vorgang({ sourceType: "allocation" }))).toBe("Bank");
    // Das Kontenblatt darf auch die Steuerberatung öffnen (siehtSeite)
    expect(html(vorgang({ sourceType: "lohn", konto: "1741" }), "steuerberatung")).toContain('href="/konten/1741?');
  });

  it("Anteil aus dem Anlagenverzeichnis ohne Buchung: zur Anlage; gebuchte AfA ins Kontenblatt", () => {
    const anlage = { id: "77777777-8888-4999-8aaa-bbbbbbbbbbbb", name: "Firmenwagen", ausPlan: true };
    expect(html(vorgang({ sourceType: "asset", buchungId: "", text: "Firmenwagen · anteilig", anlage }))).toBe(
      '<a href="/anlagen/77777777-8888-4999-8aaa-bbbbbbbbbbbb">Anlage Firmenwagen · anteilig</a>',
    );
    expect(html(vorgang({ sourceType: "asset", konto: "0320", text: "Firmenwagen", anlage: { ...anlage, ausPlan: false } }))).toContain('href="/konten/0320?');
  });
});
