import { liquiditaetsVorschau } from "@haben/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LiquiditaetVerlauf, zahlungsverhaltenText } from "./LiquiditaetVerlauf.tsx";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => createElement("a", { href: to }, children),
}));

// Eine Darlehensrate (#1381) im aufgeklappten Zeitraum: Der Inhaber springt zu den Darlehen, die Steuerberatung sieht den Text
const vorschau = liquiditaetsVorschau({
  heute: "2026-11-20",
  horizont: "4w",
  start: 5000_00,
  posten: [
    {
      datum: "2026-11-30",
      betrag: 1000_00,
      richtung: "aus",
      text: "Hausbank, Rate wie zuletzt gezahlt",
      quelle: { art: "darlehen", id: "d1" },
      sicherheit: "erwartet",
    },
  ],
});
const zeile = (rolle: string) => renderToStaticMarkup(createElement(LiquiditaetVerlauf, { vorschau, offen: "2026-11-30", rolle }));

describe("Liquiditätsvorschau: Darlehensrate im Zeitraum", () => {
  it("verlinkt für den Inhaber auf die Darlehen", () => {
    expect(zeile("inhaber")).toContain('Darlehen</span> <a href="/darlehen">Hausbank, Rate wie zuletzt gezahlt</a>');
  });

  it("zeigt der Steuerberatung, die die Darlehen nicht öffnen kann, nur den Text", () => {
    const html = zeile("steuerberatung");
    expect(html).toContain("Darlehen</span> Hausbank, Rate wie zuletzt gezahlt");
    expect(html).not.toContain('href="/darlehen"');
  });
});

describe("Zahlungsverhalten in der Liquiditätsliste", () => {
  const mitZahlungsverhalten = liquiditaetsVorschau({
    heute: "2026-02-16",
    horizont: "4w",
    start: 5000_00,
    posten: [
      {
        datum: "2026-03-11",
        betrag: 1190_00,
        richtung: "ein",
        text: "RE-2026-011 · Nordwerk Software GmbH",
        quelle: { art: "rechnung", id: "r1" },
        sicherheit: "erwartet",
        zahlungsverhalten: { faellig: "2026-02-27", tage: 12 },
      },
    ],
  });

  it("nennt Fälligkeit und erwarteten Tag in der Zeile", () => {
    const html = renderToStaticMarkup(createElement(LiquiditaetVerlauf, { vorschau: mitZahlungsverhalten, offen: "2026-03-09", rolle: "inhaber" }));
    expect(html).toContain("fällig 27.02.2026, Kunde zahlt im Schnitt 12 Tage später");
  });

  it("formuliert Tage später und früher", () => {
    expect(zahlungsverhaltenText(1)).toBe("1 Tag später");
    expect(zahlungsverhaltenText(-3)).toBe("3 Tage früher");
  });
});
