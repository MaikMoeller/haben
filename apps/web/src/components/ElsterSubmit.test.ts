import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, search }: { children: ReactNode; to: string; search: { bereich: string } }) =>
    createElement("a", { href: `${to}?bereich=${search.bereich}` }, children),
}));
import { ElsterSubmit, HERSTELLER_ID_DOCS, sendeStand, type ElsterSetup } from "./ElsterSubmit.tsx";

const ZERTIFIKAT = { filename: "haben.pfx", validUntil: null };
const OHNE_ERIC: ElsterSetup = { mode: "simuliert", herstellerIdConfigured: false, certificate: ZERTIFIKAT };
const OHNE_ID: ElsterSetup = { mode: "eric", herstellerIdConfigured: false, certificate: ZERTIFIKAT };
const OHNE_ZERTIFIKAT: ElsterSetup = { mode: "eric", herstellerIdConfigured: true, certificate: null };
const BEREIT: ElsterSetup = { mode: "eric", herstellerIdConfigured: true, certificate: ZERTIFIKAT };

const karte = (setup: ElsterSetup) =>
  renderToStaticMarkup(
    createElement(ElsterSubmit, {
      setup,
      title: "An ELSTER übermitteln",
      ready: true,
      busy: false,
      confirmTitle: "Voranmeldung verbindlich senden?",
      confirmText: "Die Voranmeldung geht an das Finanzamt.",
      footer: "Die PIN wird nicht gespeichert.",
      onSubmit: async () => undefined,
    }),
  );

/** Was ohne Aufklappen zu sehen ist: alles außer dem Inhalt eines zugeklappten Abschnitts */
const sichtbar = (html: string) => html.replace(/<div class="form-section-inhalt">[\s\S]*?<\/form><\/div>/, "");

describe("Sendekarte je nach Einrichtung (#2114)", () => {
  it("unterscheidet ohne ERiC, ohne Hersteller-ID, ohne Zertifikat und bereit", () => {
    expect([OHNE_ERIC, OHNE_ID, OHNE_ZERTIFIKAT, BEREIT].map(sendeStand)).toEqual(["ohne-eric", "ohne-hersteller-id", "ohne-zertifikat", "bereit"]);
    // Ohne ERiC zählt das Zertifikat nicht: gesendet wird ohnehin nur simuliert
    expect(sendeStand({ ...OHNE_ERIC, certificate: null })).toBe("ohne-eric");
  });

  it("ohne ERiC: zugeklappt „Über ERiC senden · nicht eingerichtet“ mit Link zur Einrichtung, das simulierte Senden darin", () => {
    const html = karte(OHNE_ERIC);
    // Benannt nach dem Titel: Auf der Jahreserklärung steht der Abschnitt je Erklärung, gleich benannte Bereiche verwechselt man
    expect(html).toContain('<section class="form-section form-section-zu" aria-label="Über ERiC senden: An ELSTER übermitteln">');
    expect(html).toContain('<details><summary><h3 id="');
    expect(html).toMatch(/>Über ERiC senden<\/h3><span class="form-section-kurz">nicht eingerichtet<\/span><\/summary>/);
    expect(sichtbar(html)).toContain('<a href="/einstellungen?bereich=elster">ERiC einrichten</a>');
    // Kein offenes PIN-Feld, kein Knopf außerhalb des Abschnitts
    expect(sichtbar(html)).not.toContain("Zertifikats-PIN");
    expect(sichtbar(html)).not.toContain("<button");
    // Aufgeklappt: das Formular wie bisher, benannt nach dem Titel, ohne zweite Überschrift
    expect(html).toContain('<form class="stack" aria-label="An ELSTER übermitteln" novalidate="">');
    expect(html).not.toContain("<h2");
    expect(html).toContain("Zertifikats-PIN");
    expect(html).toContain(">Nur prüfen</button>");
    expect(html).toContain(">Prüfen und testweise senden</button>");
  });

  it("mit ERiC, aber ohne Hersteller-ID: ein Satz mit Link auf die Anleitung, kein Knopf, kein PIN-Feld", () => {
    const html = karte(OHNE_ID);
    expect(html).toContain('aria-label="Über ERiC senden: An ELSTER übermitteln"');
    expect(html).toContain("Zum Senden fehlt die eigene Hersteller-ID (ELSTER_HERSTELLER_ID).");
    // In den Einstellungen lässt sich die Hersteller-ID nicht eintragen (sie steht in der Umgebung): der Link führt zur Anleitung
    expect(html).toContain(
      `<a href="${HERSTELLER_ID_DOCS}" target="_blank" rel="noopener noreferrer">Hersteller-ID beantragen<span class="visually-hidden"> (öffnet in neuem Tab)</span></a>`,
    );
    expect(HERSTELLER_ID_DOCS).toBe("https://haben.app/einrichtung-elster.html#hersteller-id-beantragen");
    expect(html).not.toContain("/einstellungen");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Zertifikats-PIN");
    expect(html).not.toContain("<details");
  });

  it("ohne Zertifikat: „Nur prüfen“ bleibt, der Satz verlinkt zum Hochladen, PIN, Test-Schalter und Sendeknopf fehlen", () => {
    const html = karte(OHNE_ZERTIFIKAT);
    expect(html).toContain("<h2");
    expect(html).toContain('Zum Senden fehlt das Zertifikat. <a href="/einstellungen?bereich=elster">In den Einstellungen hochladen</a>');
    expect(html).toContain(">Nur prüfen</button>");
    expect(html).not.toContain("Zertifikats-PIN");
    expect(html).not.toContain("Nur Testübermittlung");
    expect(html).not.toContain('type="submit"');
  });

  it("bereit: Zertifikat, PIN, Test-Schalter, „Nur prüfen“ und Sendeknopf wie bisher", () => {
    const html = karte(BEREIT);
    expect(html).toContain('<h2 id="');
    expect(html).toContain("Zertifikat hinterlegt");
    expect(html).toContain("Zertifikats-PIN");
    expect(html).toContain("Nur Testübermittlung");
    expect(html).toContain(">Nur prüfen</button>");
    expect(html).toContain(">Prüfen und testweise senden</button>");
    expect(html).not.toContain("<details");
  });
});
