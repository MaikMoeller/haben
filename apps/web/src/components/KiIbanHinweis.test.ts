import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KiIbanAnsage, KiIbanHinweis } from "./KiIbanHinweis.tsx";

const abweichung = {
  kontaktIbans: ["DE75512108001245126199"],
  geleseneIban: "DE02120300000000202051",
  fundstelle: "Bankverbindung: IBAN DE02 1203 0000 0000 2020 51",
};
const html = (wert: typeof abweichung | (Omit<typeof abweichung, "fundstelle"> & { fundstelle: null }) | null) =>
  renderToStaticMarkup(createElement(KiIbanHinweis, { abweichung: wert }));

describe("Hinweis auf eine abweichende, von der KI gelesene IBAN (#487)", () => {
  it("nennt beide IBANs in Vierergruppen und die Fundstelle, als benannter Bereich für Screenreader", () => {
    const hinweis = html(abweichung);
    expect(hinweis).toContain("DE75 5121 0800 1245 1261 99");
    expect(hinweis).toContain("DE02 1203 0000 0000 2020 51");
    expect(hinweis).toContain("„Bankverbindung: IBAN DE02 1203 0000 0000 2020 51“");
    const ueberschrift = /<section[^>]*aria-labelledby="([^"]+)"/.exec(hinweis)?.[1];
    expect(hinweis).toContain(`<h2 id="${ueberschrift}"`);
  });

  it("ordnet jede IBAN ihrer Herkunft zu: die des Kontakts und die auf dem Beleg nicht vertauscht", () => {
    const paare = [...html(abweichung).matchAll(/<dt>([^<]+)<\/dt><dd[^>]*>([^<]+)<\/dd>/g)].map(([, begriff, iban]) => [begriff, iban]);
    expect(paare).toEqual([
      ["Im Kontakt", "DE75 5121 0800 1245 1261 99"],
      ["Auf dem Beleg", "DE02 1203 0000 0000 2020 51"],
    ]);
  });

  it("sagt, dass es ein Lesefehler sein kann, und verlangt keine Entscheidung", () => {
    const hinweis = html(abweichung);
    expect(hinweis).toContain("Lesefehler");
    expect(hinweis).not.toContain("<button");
    expect(hinweis).not.toMatch(/nicht auswählen|gesperrt|entscheide/i);
  });

  it("nennt zuerst Anlass und Handlung, dann die IBANs, darunter das Vorgehen; ohne „Rechnung“, weil es auch eine Gutschrift sein kann", () => {
    const hinweis = html(abweichung);
    const stellen = ["bekanntes Muster für Betrug", "DE75 5121", "Fundstelle laut KI", "Lesefehler", "IBAN im Kontakt"].map((t) => hinweis.indexOf(t));
    expect(stellen).not.toContain(-1);
    expect(stellen).toEqual(stellen.toSorted((a, b) => a - b));
    expect(hinweis).not.toMatch(/Rechnung|vor dem Bezahlen/);
  });

  it("nennt alle bekannten IBANs des Kontakts (#915)", () => {
    const hinweis = html({ ...abweichung, kontaktIbans: ["DE75512108001245126199", "DE02100100100006820101"] });
    expect(hinweis.indexOf("DE75 5121")).toBeLessThan(hinweis.indexOf("DE02 1001 0010 0006 8201 01"));
    expect(hinweis).toContain("DE02 1001 0010 0006 8201 01");
  });

  it("lässt die IBANs von einer Übersetzung im Browser unberührt", () => {
    expect(html(abweichung).match(/<dd[^>]*translate="no"/g)).toHaveLength(2);
  });

  it("hält einen leeren Live-Bereich bereit und nennt die Abweichung darin kurz (WCAG 4.1.3)", () => {
    const ansage = (wert: typeof abweichung | null) => renderToStaticMarkup(createElement(KiIbanAnsage, { abweichung: wert }));
    expect(ansage(null)).toBe('<span class="visually-hidden" role="status"></span>');
    expect(ansage(abweichung)).toBe('<span class="visually-hidden" role="status">Bankverbindung prüfen: andere IBAN auf dem Beleg</span>');
    // Der Hinweis selbst lässt ohne Abweichung nichts zurück, was die Abstände der übrigen Hinweise stört
    expect(html(null)).toBe("");
  });

  it("lässt die Zeile weg, wenn die KI keine Fundstelle nennt", () => {
    expect(html({ ...abweichung, fundstelle: null })).not.toContain("Fundstelle");
  });
});
