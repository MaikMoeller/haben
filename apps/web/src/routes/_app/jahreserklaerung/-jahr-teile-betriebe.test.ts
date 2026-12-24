import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Data } from "../../../components/jahreserklaerung/typen.ts";
import { EstSection } from "./-jahr-est.tsx";
import { EuerSection, History } from "./-jahr-teile.tsx";

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));
vi.mock("../../../server/functions/annual.ts", () => ({ getMeinElsterWerte: vi.fn(), saveAnnualFigures: vi.fn() }));
vi.mock("../../../server/functions/assets.ts", () => ({ bookDepreciationFn: vi.fn() }));
vi.mock("./-jahr-senden.tsx", () => ({
  FORM_LABEL: {},
  SubmitPanel: ({ betrieb }: { betrieb?: { name: string } }) => createElement("i", null, `Abgabe ${betrieb?.name}`),
}));
vi.mock("../../../components/AfaBuchen.tsx", () => ({
  useAfaBuchen: () => ({ titel: "AfA buchen", busy: false, notice: null, oeffnen: () => {}, rueckfrage: null }),
}));
vi.mock("../../../components/jahreserklaerung/ErklaerteZeilen.tsx", () => ({ ErklaerteZeilen: () => null }));
vi.mock("../../../components/jahreserklaerung/EuerTabelle.tsx", () => ({ EuerTabelle: () => null }));

/*
 * Anlage EÜR je Betrieb (#484, Stufe 3-5): Die Liste „Anlage EÜR für“ zeigt jeden Betrieb mit Stand und Ergebnis, wählt einen Betrieb oder Gesamt; die Karte trägt den Namen des
 * Betriebs. Die Einkommensteuer zeigt den Gewinn je Betrieb und bietet das Kopieren des Gesamtgewinns nicht an.
 */

const zeilen = { einnahmen: [], ausgaben: [], privat: [], korrekturen: [] };
const betrieb = (id: string, name: string, sent: object | null) => ({
  betrieb: { id, name, einkunftsart: "selbstaendig" },
  einnahmen: 0,
  ausgaben: 0,
  gewinn: 1000,
  anlagen: [],
  issues: [],
  erklaert: {},
  sent,
  submitted: null,
  iabBerichtigung: false,
  afaBuchen: null,
  ohneZuordnung: 0,
});

const data = (betriebe: object[]) =>
  ({
    year: 2025,
    laufend: false,
    rechtsform: "einzelunternehmen",
    herstellerIdConfigured: false,
    arbeitszimmerAufstellung: false,
    euerRows: zeilen,
    euerBetriebe: betriebe.map((b) => ({ id: (b as { betrieb: { id: string } }).betrieb.id, euerRows: zeilen })),
    euer: { einnahmen: 0, ausgaben: 0, gewinn: 2000, anlagen: [], issues: [], erklaert: {}, sent: null, submitted: null, afaBuchen: null, betriebe },
  }) as unknown as Data;

describe("Anlage EÜR je Betrieb auf der Seite (#484)", () => {
  it("zeigt die Liste der Betriebe mit Stand und Ergebnis und beginnt beim ersten Betrieb ohne Abgabe", () => {
    const html = renderToStaticMarkup(
      createElement(EuerSection, {
        data: data([betrieb("a", "Beratung", { createdAt: "2026-03-01T10:00:00Z" }), betrieb("b", "Photovoltaik", null)]),
        gewaehlt: undefined,
        onWahl: () => {},
      }),
    );
    expect(html).toContain('aria-label="Anlage EÜR für"');
    expect(html).not.toContain("<select");
    // Name, Stand und Ergebnis jedes Betriebs; gewählt ist der offene, Gesamt steht dabei
    expect(html).toMatch(/Beratung.*Übermittelt.*Gewinn.*10,00/);
    expect(html).toMatch(/Photovoltaik.*Offen.*Gewinn/);
    expect(html).toContain("Gesamt");
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-current="page"[^>]*>(?:(?!<\/button>).)*Photovoltaik/);
    expect(html).toContain("Anlage EÜR Photovoltaik");
    expect(html).not.toContain("Anlage EÜR Beratung");
    expect(html).toContain("Abgabe Photovoltaik");
  });

  it("nennt den Stand eines Betriebs: vermerkt, offen und offen mit Warnungen", () => {
    const fehler = (n: number) => Array.from({ length: n }, () => ({ tone: "fehler", text: "x" }));
    const html = renderToStaticMarkup(
      createElement(EuerSection, {
        data: data([
          { ...betrieb("a", "Beratung", null), submitted: { filedOn: "2026-03-01" } },
          betrieb("b", "Photovoltaik", null),
          { ...betrieb("c", "Lehre", null), issues: fehler(2) },
        ]),
        gewaehlt: "gesamt",
        onWahl: () => {},
      }),
    );
    expect(html).toMatch(/Beratung.*Vermerkt/);
    expect(html).toMatch(/Lehre.*2 Warnungen/);
    expect(html).not.toMatch(/Offen · /);
  });

  // Review Runde 3, Befund 3: Im laufenden Jahr trägt jeder Betrieb den Fehler „erst nach Ablauf des Jahres“ (laufend). Die Karte zählt ihn nicht
  // (cardIssues, sperrgrund), die Kachel schon: jede Kachel stünde rot auf „Offen · 1 Fehler“, die Karte darunter ohne Warnung.
  it("Review Runde 3: zählt in der Kachel nur die Fehler, die auch die Karte zählt, nicht den des laufenden Jahres", () => {
    const laufend = { tone: "fehler", text: "Die Erklärung lässt sich erst nach Ablauf des Jahres übermitteln.", laufend: true };
    const html = renderToStaticMarkup(
      createElement(EuerSection, { data: data([{ ...betrieb("a", "Beratung", null), issues: [laufend] }]), gewaehlt: undefined, onWahl: () => {} }),
    );
    expect(html).not.toMatch(/Offen · \d+ Fehler/);
  });

  // Review Runde 3b, Befund 4: Die Karte nennt offene Punkte als „2 Warnungen“ (Ton warn, DESIGN.md › Offene Punkte: die Zahl ist das Wort des Status,
  // nicht „Offen“ mit der Zahl). Die Kachel darüber sagt zum selben Punkt „Offen · 2 Fehler“ in Rot; am Bild 03-vermietung-gewaehlt steht „Offen · 1 Fehler“
  // über „1 Warnung“.
  it("Review Runde 3b: die Kachel nennt die Fehler des Betriebs mit demselben Wort wie die Karte", () => {
    const fehler = (n: number) => Array.from({ length: n }, () => ({ tone: "fehler", text: "x" }));
    const html = renderToStaticMarkup(
      createElement(EuerSection, {
        data: data([
          { ...betrieb("a", "Beratung", null), submitted: { filedOn: "2026-03-01" } },
          { ...betrieb("c", "Lehre", null), issues: fehler(2) },
        ]),
        gewaehlt: "gesamt",
        onWahl: () => {},
      }),
    );
    expect(html).toMatch(/Lehre.*2 Warnungen/);
    expect(html).not.toMatch(/\d+ Fehler/);
  });

  // Review Runde 3b, Befund 4 (Teil 2): Ein übermittelter Betrieb, dessen IAB nach drei Jahren nicht investiert ist, trägt den Fehler „Offene
  // Investitionsabzugsbeträge mit abgelaufener Frist sind im Abzugsjahr zu korrigieren“. Die Karte zeigt „Abgegeben“ und darunter „1 Warnung“
  // (DESIGN.md › Offene Punkte: der Punkt bleibt als zweiter Status stehen); die Kachel zeigt nur „Übermittelt“ in Grün.
  it("Review Runde 3b: die Kachel eines abgegebenen Betriebs zeigt dessen Fehler wie die Karte", () => {
    const iab = { tone: "fehler", text: "Offene Investitionsabzugsbeträge mit abgelaufener Frist sind im Abzugsjahr zu korrigieren.", link: "/anlagen" };
    const html = renderToStaticMarkup(
      createElement(EuerSection, {
        data: data([{ ...betrieb("a", "Beratung", { createdAt: "2026-03-01T10:00:00Z" }), issues: [iab] }, betrieb("b", "Photovoltaik", null)]),
        gewaehlt: "gesamt",
        onWahl: () => {},
      }),
    );
    expect(html).toMatch(/Beratung.*Übermittelt.*1 Warnung.*Photovoltaik/);
  });

  it("zeigt den Betrieb aus der Adresse, nicht den ersten offenen; ein unbekannter fällt auf den Anfang zurück", () => {
    const betriebe = [betrieb("a", "Beratung", { createdAt: "2026-03-01T10:00:00Z" }), betrieb("b", "Photovoltaik", null)];
    const mit = (gewaehlt: string) => renderToStaticMarkup(createElement(EuerSection, { data: data(betriebe), gewaehlt, onWahl: () => {} }));
    expect(mit("a")).toContain("Anlage EÜR Beratung");
    expect(mit("gesamt")).toContain("Anlage EÜR Gesamt");
    expect(mit("c")).toContain("Anlage EÜR Photovoltaik");
  });

  it("beginnt bei Gesamt, wenn alle Betriebe abgegeben sind, und bietet dort keine Abgabe an", () => {
    const sent = { createdAt: "2026-03-01T10:00:00Z" };
    const html = renderToStaticMarkup(
      createElement(EuerSection, { data: data([betrieb("a", "Beratung", sent), betrieb("b", "Photovoltaik", sent)]), gewaehlt: undefined, onWahl: () => {} }),
    );
    expect(html).toContain("Anlage EÜR Gesamt");
    expect(html).toContain("Die Anlage EÜR gibst du je Betrieb ab");
    // Region und Überschrift heißen gleich
    expect(html).toContain('aria-label="Anlage EÜR Gesamt"');
    expect(html).not.toContain("Abgabe ");
  });

  it("zeigt in der Einkommensteuer den Gewinn je Betrieb ohne Kopieren", () => {
    const est = {
      einkunftsart: null,
      taetigkeit: "",
      gewinn: 3000,
      gewinnermittlung: "euer",
      uebergang: 0,
      issues: [],
      betriebe: [
        { name: "Beratung", einkunftsart: "selbstaendig", gewinn: 1000 },
        { name: "Photovoltaik", einkunftsart: "gewerbe", gewinn: 2000 },
      ],
    } as unknown as NonNullable<Data["est"]>;
    const html = renderToStaticMarkup(createElement(EstSection, { year: 2025, est, gewst: null, laufend: false }));
    expect(html).toContain("Anlage S: Beratung");
    expect(html).toContain("Anlage G: Photovoltaik");
    expect(html).toContain("je Betrieb in Mein ELSTER");
    expect(html).not.toContain("Mein ELSTER öffnen");
  });

  // Selbstprüfung 3-5, Befund 4: Im Verlauf stehen die Übermittlungen der Betriebe als gleiche Zeilen „Anlage EÜR“ untereinander; welcher Betrieb
  // gemeint ist, sieht man nicht
  it("Review 3-5: nennt im Verlauf den Betrieb einer Anlage EÜR", () => {
    const eintrag = (id: string, betriebId: string, betriebName: string) => ({
      id,
      betriebId,
      betriebName,
      form: "euer",
      kind: "send",
      ok: true,
      code: 0,
      message: "",
      correctsId: null,
      transferTicket: null,
      hasPdf: false,
      createdAt: "2026-03-01T10:00:00Z",
    });
    const d = {
      ...data([betrieb("a", "Beratung", null), betrieb("b", "Photovoltaik", null)]),
      history: [eintrag("1", "a", "Beratung"), eintrag("2", "b", "Photovoltaik")],
    } as unknown as Data;
    const html = renderToStaticMarkup(createElement(History, { data: d }));
    expect(html).toContain("Beratung");
    expect(html).toContain("Photovoltaik");
  });

  // Design-Prüfung 3-5, P2-6: Den Namen liefert der Server mit der Abgabe, auch wenn die Betriebe danach ausgeschaltet sind
  it("Design 3-5: nennt im Verlauf den Betrieb auch ohne eingeschaltete Betriebe", () => {
    const ohne = data([]);
    const d = {
      ...ohne,
      euer: { ...ohne.euer, betriebe: null },
      history: [
        {
          id: "1",
          betriebId: "a",
          betriebName: "Beratung",
          form: "euer",
          kind: "send",
          ok: true,
          code: 0,
          message: "",
          correctsId: null,
          transferTicket: null,
          hasPdf: false,
          createdAt: "2026-03-01T10:00:00Z",
        },
      ],
    } as unknown as Data;
    expect(renderToStaticMarkup(createElement(History, { data: d }))).toContain("Beratung");
  });
});
