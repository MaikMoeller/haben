import type { PlanZeile } from "@haben/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PlanAusgenommen } from "./PlanAusgenommen.tsx";
import type { PlanBearbeitungsAktionen } from "./PlanBearbeitung.tsx";
import { PlanBestandteile, type PlanSteuer } from "./PlanBestandteile.tsx";
import { PlanTabelle } from "./PlanTabelle.tsx";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));

const z = (teil: Partial<PlanZeile> & Pick<PlanZeile, "kostenart" | "betraege">): PlanZeile => ({
  ...{ herkunft: "vorjahr", herkunftId: null, bezeichnung: "", basis: null, ausgenommen: null },
  ...teil,
});
const GRUND = "Nur in einem Monat und mehr als ein Viertel der Kostenart";
const POLICE = z({ kostenart: "versicherungen", herkunftId: "p", bezeichnung: "Haftpflicht AG", betraege: [90_000], ausgenommen: GRUND });

type Klick = ((zeile: PlanZeile) => void) | undefined;
const ausgenommen = (onUebernehmen: Klick, zeile = POLICE) =>
  renderToStaticMarkup(createElement(PlanAusgenommen, { form: "form43", zeilen: [zeile], busy: false, onUebernehmen }));
/** Die Planung mit geöffneter Zeile „Steuern, Versicherungen, Beiträge“ */
const tabelle = (zeilen: PlanZeile[], onAusnehmen: Klick, offen = "steuernVersicherungenBeitraege") =>
  renderToStaticMarkup(
    createElement(PlanTabelle, {
      ...{
        form: "form43",
        zeilen,
        monate: ["2027-01-01"],
        titel: "Plan 2027",
        jahr: "2027",
        offen,
        onAusnehmen,
        busy: false,
      },
    }),
  );

describe("Tabellen der Planung (#1611)", () => {
  it("bietet Einmaliges mit Grund zum Übernehmen an, wer nur liest, sieht keinen Knopf", () => {
    const html = ausgenommen(() => {});
    expect(html).toContain('aria-label="Haftpflicht AG übernehmen"');
    expect(html).toContain(GRUND);
    expect(html).toContain("übernimm es");
    expect(ausgenommen(undefined)).not.toMatch(/<button|übernimm es/);
  });

  it("lässt nur einzeln Übernommenes wieder ausnehmen", () => {
    const zeilen = [{ ...POLICE, ausgenommen: null }, z({ kostenart: "versicherungen", betraege: [12_000] })];
    expect(tabelle(zeilen, () => {}).match(/nicht einplanen"/g)).toHaveLength(1);
    expect(tabelle(zeilen, undefined)).not.toContain("<button");
  });

  it("nennt die Kostenart, wenn eine Zeile der BWA mehrere fasst, sonst nicht", () => {
    const versicherung = z({ kostenart: "versicherungen", betraege: [60_000] });
    const steuern = z({ kostenart: "betrieblicheSteuern", betraege: [42_000] });
    const beide = tabelle([versicherung, steuern, { ...POLICE, ausgenommen: null }], undefined);
    const herkunft = '<div class="small muted">Bisherige Buchungen';
    expect(beide).toContain(`<th scope="row">Versicherungen und Beiträge${herkunft}</div>`);
    expect(beide).toContain(`<th scope="row">Betriebliche Steuern${herkunft}</div>`);
    expect(beide).toContain(`Haftpflicht AG${herkunft} · Versicherungen und Beiträge</div>`);
    expect(tabelle([{ ...POLICE, ausgenommen: null }], undefined)).not.toContain("Versicherungen und Beiträge");
  });

  it("bindet die Bearbeitung nur ein, wenn der gespeicherte Plan sie ausdrücklich freigibt", () => {
    const aktionen: PlanBearbeitungsAktionen = {
      version: 3,
      regler: 0,
      reglerJeKostenart: {},
      onMonat: () => {},
      onRegler: () => {},
    };
    const zeilen = [z({ kostenart: "versicherungen", betraege: [60_000] }), z({ kostenart: "betrieblicheSteuern", betraege: [42_000] })];
    const html = renderToStaticMarkup(
      createElement(PlanTabelle, {
        form: "form43",
        zeilen,
        monate: ["2027-01-01"],
        titel: "Plan 2027",
        jahr: "2027",
        offen: "steuernVersicherungenBeitraege",
        onAusnehmen: undefined,
        busy: false,
        bearbeiten: aktionen,
      }),
    );
    expect(html).toContain("Monatswerte bearbeiten");
    expect(html.match(/Veränderung [^<]* in %/g)).toHaveLength(2);
    expect(tabelle(zeilen, undefined)).not.toContain("Monatswerte bearbeiten");
  });

  it("nennt einen Posten ohne Namen überall nach seiner Kostenart", () => {
    const fremd = z({ kostenart: "neutralAufwand", betraege: [12_000] });
    const zeile = tabelle([fremd], () => {}, "sonstigeAufwendungen");
    expect(zeile).toContain('<th scope="row">Sonstiger neutraler Aufwand<div class="small muted">Bisherige Buchungen</div>');
    expect(zeile).toContain('aria-label="Sonstiger neutraler Aufwand nicht einplanen"');
    const liste = ausgenommen(() => {}, { ...fremd, ausgenommen: "Betriebs- oder periodenfremd" });
    expect(liste).toContain(
      '<th scope="row">Sonstiger neutraler Aufwand<div class="small muted">Zinsen und sonstige Aufwendungen · Betriebs- oder periodenfremd',
    );
    expect(liste).toContain('aria-label="Sonstiger neutraler Aufwand übernehmen"');
    // Heißt die Zeile der BWA wie die Kostenart, steht der Name nur einmal da
    expect(ausgenommen(() => {}, z({ kostenart: "raum", betraege: [100], ausgenommen: GRUND }))).toContain(`Raumkosten<div class="small muted">${GRUND}`);
  });

  it("stellt „Nicht einplanen“ ans Ende der Zeile und unterscheidet gleichnamige Posten", () => {
    const zeilen = [
      { ...POLICE, ausgenommen: null },
      z({ kostenart: "betrieblicheSteuern", herkunftId: "p", bezeichnung: "Haftpflicht AG", betraege: [42_000] }),
    ];
    const html = tabelle(zeilen, () => {});
    expect(html.match(/aria-label="[^"]* nicht einplanen"/g)).toEqual([
      'aria-label="Haftpflicht AG, Versicherungen und Beiträge, nicht einplanen"',
      'aria-label="Haftpflicht AG, Betriebliche Steuern, nicht einplanen"',
    ]);
    expect(html.match(/<\/td><td class="num"><button/g)).toHaveLength(2);
    expect(html).toContain("Aktion");
    // Ohne einen Posten, den man ausnehmen kann, bleibt keine leere Spalte
    expect(tabelle([z({ kostenart: "versicherungen", betraege: [12_000] })], () => {})).not.toContain("Aktion");
  });

  describe("Steuersatz (#3933)", () => {
    const regeln = { kleinunternehmer: false, ohneVorsteuerabzug: false };
    const mitSatz = (zeilen: PlanZeile[], steuer: PlanSteuer | undefined, offen = "raum") =>
      renderToStaticMarkup(
        createElement(PlanBestandteile, {
          ...{ form: "form43", zeilen, onAusnehmen: undefined, steuer, busy: false },
          zeile: { key: offen, label: "Raumkosten", art: "zeile", jahr: 0, monate: [], herkuenfte: [] },
        }),
      );
    const geschaetzt = z({ kostenart: "raum", betraege: [12_000], steuersatz: 1900 });
    const miete = z({ kostenart: "raum", herkunft: "dauerbeleg", herkunftId: "m", bezeichnung: "Büromiete", betraege: [50_000] });
    const steuer = (over: Partial<PlanSteuer> = {}): PlanSteuer => ({ regeln, ab: "2027-01-01", onWahl: () => {}, ...over });

    it("lässt ihn nur an geschätzten Zeilen wählen, am Vertrag steht er im Dauerbeleg", () => {
      const html = mitSatz([geschaetzt, miete], steuer());
      expect(html.match(/role="combobox"/g)).toHaveLength(1);
      expect(html).toContain('aria-label="Steuersatz Raumkosten"');
      expect(html).toContain("Liquiditätsvorschau");
    });

    it("zeigt ihn als Text, wo man nur liest, und gar nicht am Vorschlag oder bei Kleinunternehmern", () => {
      const lesen = mitSatz([geschaetzt], steuer({ onWahl: undefined }));
      expect(lesen).not.toContain("combobox");
      expect(lesen).toMatch(/<td>19\s%<\/td>/);
      for (const ohne of [undefined, steuer({ regeln: { ...regeln, kleinunternehmer: true } })])
        expect(mitSatz([geschaetzt], ohne)).not.toContain("Steuersatz");
    });
  });
});
