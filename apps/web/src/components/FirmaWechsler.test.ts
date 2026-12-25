import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FirmaDropdown, FirmaListe, FirmaWechsler, ZumFirmenportal } from "./FirmaWechsler.tsx";
import { Icon } from "./Icon.tsx";

const firmen = (anzahl: number) => Array.from({ length: anzahl }, (_, i) => ({ name: `Filiale ${i + 1}`, url: `https://filiale${i + 1}.example.de` }));
const html = (anzahl: number) => renderToStaticMarkup(createElement(FirmaWechsler, { andere: firmen(anzahl), firmenportal: null }));

describe("FirmaWechsler", () => {
  it("hat bis 19 anderen Firmen kein Suchfeld, ab 20 eins", () => {
    expect(html(19)).not.toContain("<input");
    expect(html(20)).toContain('type="search"');
  });

  it("ist zugeklappt und nennt der Zeile die Liste, die sie aufklappt", () => {
    const zeile = /<button[^>]*aria-expanded="false"[^>]*aria-controls="([^"]+)"/.exec(html(2));
    expect(zeile).not.toBeNull();
    expect(html(2)).toMatch(new RegExp(`<div[^>]*id="${zeile![1]}"[^>]*hidden=""`));
    expect(html(2).match(/<a /g)).toHaveLength(2);
  });

  // Rückmeldung in #1006: das Gebäude vor dem Text wie bei den Menüpunkten und eingeklappt, der Pfeil bleibt rechts
  it("zeigt das Gebäude vor dem Text und den Pfeil nach unten rechts", () => {
    const zeile = /<button[^>]*>(.*?)<\/button>/.exec(html(2))![1]!;
    const symbol = (name: "company" | "chevron-down", size?: number) => renderToStaticMarkup(createElement(Icon, { name, size }));
    expect(zeile).toBe(`${symbol("company")}<span class="firma-wechsler-text">Firma wechseln</span>${symbol("chevron-down", 16)}`);
  });
});

describe("FirmaDropdown (#3918)", () => {
  const dropdown = (firma: string | null) => renderToStaticMarkup(createElement(FirmaDropdown, { firma, andere: firmen(2), firmenportal: null }));
  /** Text des Knopfs ohne Markup, wie ihn ein Screenreader liest */
  const knopf = (firma: string | null) => /<button[^>]*>(.*?)<\/button>/.exec(dropdown(firma))![1]!.replace(/<[^>]+>/g, "");

  it("nennt auf dem Knopf die eigene Firma und wofür er da ist", () => {
    expect(knopf("Studio Nord")).toBe("Firma wechseln: Studio Nord");
    // Solange in den Firmendaten kein Name steht
    expect(knopf(null)).toBe("Firma wechseln");
  });

  it("ist zugeklappt und nennt dem Knopf die Liste, die er aufklappt", () => {
    const html = dropdown("Studio Nord");
    const id = /<button[^>]*aria-expanded="false"[^>]*aria-controls="([^"]+)"/.exec(html)![1];
    expect(html).toMatch(new RegExp(`<div[^>]*id="${id}"[^>]*aria-label="Firma wechseln"[^>]*hidden=""`));
  });
});

describe("FirmaListe (#3918)", () => {
  const liste = (andere: { name: string; url: string; farbe?: string }[], firmenportal: string | null = null) =>
    renderToStaticMarkup(createElement(FirmaListe, { andere, firmenportal }));

  it("zeigt vor dem Namen den Anfangsbuchstaben, in der Farbe der Firma mit lesbarer Schrift", () => {
    const html = liste([
      { name: "ärztehaus West", url: "https://west.example.de" },
      { name: "Werkstatt Süd", url: "https://sued.example.de", farbe: "#B45309" },
      { name: "Bäckerei Ost", url: "https://ost.example.de", farbe: "#F5C542" },
    ]);
    expect(html).toContain('<span class="firma-kachel" aria-hidden="true">Ä</span>');
    expect(html).toContain('style="background:#B45309;color:#FFFFFF;" aria-hidden="true">W</span>');
    expect(html).toContain('style="background:#F5C542;color:#000000;" aria-hidden="true">B</span>');
  });

  it("gibt einer Farbe, die sich nicht von der Navigation abhebt, eine helle Kante", () => {
    expect(liste([{ name: "Nacht", url: "https://nacht.example.de", farbe: "#101010" }])).toContain('class="firma-kachel brand-mark-kante"');
  });

  it("führt mit Firmenportal als letzten Eintrag dorthin, ohne steht nichts davon da", () => {
    const links = (html: string) => [...html.matchAll(/<a href="([^"]+)"/g)].map((treffer) => treffer[1]);
    expect(links(liste(firmen(2), "https://firmenportal.example.de"))).toEqual([
      "https://filiale1.example.de",
      "https://filiale2.example.de",
      "https://firmenportal.example.de/?von=haben",
    ]);
    expect(liste(firmen(2))).not.toContain("Firmenportal");
  });
});

describe("ZumFirmenportal", () => {
  it("zeigt das Gebäude vor dem Text und den Pfeil nach rechts, Ziel mit ?von=haben", () => {
    const link = renderToStaticMarkup(createElement(ZumFirmenportal, { url: "https://firmenportal.example.de" }));
    const symbol = (name: "company" | "chevron-right", size?: number) => renderToStaticMarkup(createElement(Icon, { name, size }));
    expect(link).toContain('href="https://firmenportal.example.de/?von=haben"');
    expect(/<a[^>]*>(.*?)<\/a>/.exec(link)![1]).toBe(
      `${symbol("company")}<span class="firma-wechsler-text">Zum Firmenportal</span>${symbol("chevron-right", 16)}`,
    );
  });
});
