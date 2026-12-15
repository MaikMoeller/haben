import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Die Formulare brauchen Router und Serverfunktionen erst beim Absenden
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: async () => {} }), useNavigate: () => async () => {} }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => async () => ({}) }));
vi.mock("../server/functions/leistungen.ts", () => ({ saveServiceEntry: () => {} }));

import { ServiceEntryForm } from "./ServiceEntryForm.tsx";

const aktiv = { id: "00000000-0000-4000-8000-000000000001", name: "Rheinpixel GmbH", hourlyRateCents: 9500, eintraege: 0, inactive: false };
const archiviert = { id: "00000000-0000-4000-8000-000000000002", name: "Altkunde GmbH", hourlyRateCents: 8000, eintraege: 1, inactive: true };
const ohneSatz = { ...aktiv, id: "00000000-0000-4000-8000-000000000003", name: "Nordwerk GmbH", hourlyRateCents: null };
const customers = [aktiv, archiviert, ohneSatz];

/** Die Option, die das Select des Kunden gewählt zeigt; null, wenn keine (dann wählt der Browser die erste angebotene) */
function gewaehlt(html: string): string | null {
  const select = html.slice(html.indexOf("<select"), html.indexOf("</select>"));
  return /<option value="([^"]*)"[^>]*selected=""/.exec(select)?.[1] ?? null;
}

const eintrag = (defaultContactId: string) =>
  renderToStaticMarkup(createElement(ServiceEntryForm, { entry: null, customers, today: "2026-11-20", defaultContactId, onDone: () => {} }));

describe("Vorauswahl des Kunden aus ?kunde= (#1557)", () => {
  it("ein aktiver Kunde ist in „Neuer Eintrag“ gewählt", () => {
    expect(gewaehlt(eintrag(aktiv.id))).toBe(aktiv.id);
  });

  it("ein archivierter Kunde oder reiner Lieferant wird nicht angeboten, also auch nicht still vorgewählt: „Kunde wählen“", () => {
    // Sonst zeigt das Select den ersten aktiven Kunden, gespeichert würde aber für den archivierten
    expect(gewaehlt(eintrag(archiviert.id))).toBe("");
  });
});

describe("Hinweis am Stundensatz nach der Wahl des Kunden (#3156)", () => {
  /** Text des angesagten Hinweises unter „Stundensatz (€, optional)“ */
  const hinweis = (html: string) => /<span id="[^"]*-hint" class="field-hint" aria-live="polite">(.*?)<\/span>/.exec(html)?.[1];

  it("hält ohne Kunden den Platz leer, auch wenn die Vorgabe nicht angeboten wird", () => {
    expect(hinweis(eintrag(""))).toBe("");
    expect(hinweis(eintrag(archiviert.id))).toBe("");
  });

  it("nennt einen fehlenden Satz erst beim gewählten Kunden", () => {
    expect(hinweis(eintrag(ohneSatz.id))).toMatch(/^Der Kunde hat keinen Stundensatz/);
  });

  it("nennt den Satz des Kunden so, dass er ohne den Feldnamen verständlich ist", () => {
    expect(hinweis(eintrag(aktiv.id))).toBe("Ohne Angabe gilt der Stundensatz des Kunden: 95,00 €.");
  });
});
