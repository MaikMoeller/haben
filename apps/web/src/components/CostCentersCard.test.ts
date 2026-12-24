import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: vi.fn() }) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("../server/functions/kostenstellen.ts", () => ({
  archiveCostCenterFn: vi.fn(),
  createBetriebFn: vi.fn(),
  createCostCenterFn: vi.fn(),
  renameCostCenterFn: vi.fn(),
  saveBetriebe: vi.fn(),
  updateBetriebFn: vi.fn(),
}));
vi.mock("../server/functions/company.ts", () => ({ saveSphaeren: vi.fn() }));
vi.mock("../server/functions/eigene-konten.ts", () => ({
  archiveOwnAccountFn: vi.fn(),
  createOwnAccountFn: vi.fn(),
  deleteOwnAccountFn: vi.fn(),
  renameOwnAccountFn: vi.fn(),
}));

import { BetriebBearbeiten, BetriebeKarte } from "./BetriebeKarte.tsx";
import { CostCentersCard } from "./CostCentersCard.tsx";
import { KontenBereich } from "./KontenBereich.tsx";

describe("Kostenstellen in den Einstellungen (#2521)", () => {
  it("verwendet im Feld für die DATEV-Dimension standardmäßig KOST1", () => {
    const form = renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [] }));
    expect(form).toContain('role="combobox"');
    expect(form).toContain(">KOST1<");
  });

  it("zeigt gleiche Kennungen in beiden Dimensionen mit eindeutig benannten Aktionen", () => {
    const gleicheKennung = { code: "001", sphaere: null, betriebId: null, archivedAt: null };
    const costCenters = [
      { ...gleicheKennung, id: "projekt", name: "Projekt", dimension: "kost1" },
      { ...gleicheKennung, id: "standort", name: "Standort", dimension: "kost2" },
    ] as const;
    const card = renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [...costCenters] }));
    expect(card).toContain("KOST1 · 001");
    expect(card).toContain("KOST2 · 001");
    expect(card).toContain('aria-label="Kostenstelle KOST1 001 archivieren"');
    expect(card).toContain('aria-label="Kostenstelle KOST2 001 archivieren"');
  });
});

describe("Sphären an KOST1 (#497)", () => {
  const zweckbetrieb = {
    id: "sport",
    dimension: "kost1",
    code: "31",
    name: "Sportbetrieb",
    sphaere: "zweckbetrieb",
    betriebId: null,
    archivedAt: null,
  } as const;

  it("bietet den Schalter nur einer GmbH oder UG an", () => {
    expect(renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [] }))).not.toContain("Sphären erfassen");
    const gesellschaft = renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [], gesellschaft: true }));
    expect(gesellschaft).toContain("Sphären erfassen (steuerbegünstigte Körperschaft)");
    expect(gesellschaft).not.toContain(">Keine Sphäre<");
  });

  it("fragt mit eingeschalteten Sphären nach der Sphäre einer neuen KOST1-Kostenstelle", () => {
    const card = renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [], gesellschaft: true, sphaeren: true }));
    expect(card).toContain(">Keine Sphäre<");
    expect(card).toContain("Wähle den Sammelposten ausdrücklich aus.");
    expect(card).toContain("die Kennung und die Sphäre bleiben nach dem Anlegen fest");
  });

  it("blendet gespeicherte Sphären nach dem Ausschalten aus", () => {
    const card = renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [zweckbetrieb], gesellschaft: true, sphaeren: false }));
    expect(card).toContain("KOST1 · 31");
    expect(card).not.toContain(">Zweckbetrieb<");
  });

  it("zeigt die Sphäre an der Kostenstelle", () => {
    const card = renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [zweckbetrieb], gesellschaft: true, sphaeren: true }));
    expect(card).toContain("KOST1 · 31");
    expect(card).toContain(">Zweckbetrieb<");
  });
});

describe("Betriebe an KOST1 (#484)", () => {
  const pv = {
    id: "b-pv",
    name: "Photovoltaik",
    einkunftsart: "gewerbe",
    isFallback: true,
    ohneVorsteuerabzug: null,
    steuernummer: null,
    bundesland: null,
    wIdnr: null,
  } as const;
  const lehre = {
    id: "b-lehre",
    name: "Lehrtätigkeit",
    einkunftsart: "selbstaendig",
    isFallback: false,
    ohneVorsteuerabzug: null,
    steuernummer: null,
    bundesland: null,
    wIdnr: null,
  } as const;
  const kost1 = { id: "pv1", dimension: "kost1", code: "PV1", name: "PV 1", sphaere: null, betriebId: "b-pv", archivedAt: null } as const;

  it("zeigt den Schalter ohne Betriebe und ohne Formular", () => {
    const karte = renderToStaticMarkup(createElement(BetriebeKarte, { betriebe: [], aktiv: false, firmaOhneVorsteuerabzug: false, firmaBundesland: null }));
    expect(karte).toContain("Mehrere Betriebe erfassen");
    expect(karte).not.toContain("Neuer Betrieb");
  });

  it("zeigt mit eingeschalteten Betrieben die Betriebe, den Fallback, das Formular und den Hinweis zur Steuerberatung", () => {
    const karte = renderToStaticMarkup(
      createElement(BetriebeKarte, { betriebe: [pv, lehre], aktiv: true, firmaOhneVorsteuerabzug: false, firmaBundesland: null }),
    );
    expect(karte).toContain("Photovoltaik");
    expect(karte).toContain("Gewerbebetrieb");
    expect(karte).toContain("Selbständige Arbeit");
    expect(karte).toContain("Für Buchungen ohne KOST1");
    expect(karte.match(/Für Buchungen ohne KOST1/g)).toHaveLength(1);
    expect(karte).toContain('aria-label="Neuer Betrieb"');
    expect(karte).toContain("Steuerberatung");
  });

  it("fragt eine neue KOST1 nach dem Betrieb und nennt ihn an der Kostenstelle", () => {
    const karte = renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [kost1], betriebe: [pv, lehre], betriebeAktiv: true }));
    expect(karte).toContain("Betrieb");
    expect(karte).toContain("Betrieb: Photovoltaik");
    expect(karte).toContain("die Kennung und der Betrieb bleiben nach dem Anlegen fest");
  });

  it("wählt für eine neue KOST1 keinen Betrieb vor, auch nicht den für Buchungen ohne KOST1", () => {
    const karte = renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [], betriebe: [pv, lehre], betriebeAktiv: true }));
    expect(karte).toContain("Bitte wählen");
    expect(karte).not.toContain(">Photovoltaik<");
    expect(karte).not.toContain(">Lehrtätigkeit<");
  });

  it("zeigt beim Bearbeiten eines Betriebs ohne Einkunftsart „Bitte wählen“ statt Gewerbebetrieb", () => {
    const ohne = {
      id: "b-alt",
      name: "Hauptbetrieb",
      einkunftsart: null,
      isFallback: true,
      ohneVorsteuerabzug: null,
      steuernummer: null,
      bundesland: null,
      wIdnr: null,
    } as const;
    const formular = renderToStaticMarkup(
      createElement(BetriebBearbeiten, { betrieb: ohne, firmaOhne: false, firmaLand: null, busy: false, run: vi.fn(), setNotice: vi.fn(), onClose: vi.fn() }),
    );
    expect(formular).toContain("Bitte wählen");
    expect(formular).not.toContain(">Gewerbebetrieb<");
    const mit = renderToStaticMarkup(
      createElement(BetriebBearbeiten, { betrieb: pv, firmaOhne: false, firmaLand: null, busy: false, run: vi.fn(), setNotice: vi.fn(), onClose: vi.fn() }),
    );
    expect(mit).toContain("Gewerbebetrieb");
  });

  it("bietet Steuernummer, Bundesland und W-IdNr an und zeigt die gespeicherten Steuerdaten (#484)", () => {
    const mitSteuer = { ...lehre, steuernummer: "198/113/10010", bundesland: "BY", wIdnr: "DE123456788-00001" } as const;
    const karte = renderToStaticMarkup(
      createElement(BetriebeKarte, { betriebe: [pv, mitSteuer], aktiv: true, firmaOhneVorsteuerabzug: false, firmaBundesland: "BY" }),
    );
    expect(karte).toContain("Steuernummer</label>");
    expect(karte).toContain("W-IdNr</label>");
    expect(karte).toContain("Eigene Steuernummer 198/113/10010");
    expect(karte).toContain("W-IdNr DE123456788-00001");
    expect(karte.match(/Eigene Steuernummer 198/g)).toHaveLength(1);
    const formular = renderToStaticMarkup(
      createElement(BetriebBearbeiten, {
        betrieb: mitSteuer,
        firmaOhne: false,
        firmaLand: "BY",
        busy: false,
        run: vi.fn(),
        setNotice: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    expect(formular).toContain('value="198/113/10010"');
    expect(formular).toContain('value="DE123456788-00001"');
  });

  // Design 3-5, P1-3: Eigene Steuernummer und W-IdNr sind selten (DESIGN.md, Felder): zu, mit Gesetztem hinter dem Titel
  it("klappt die Steuerdaten des Betriebs ein: ohne Angabe zu, mit Angabe offen und mit Auskunft; das Bundesland erst mit Steuernummer", () => {
    const bearbeiten = (betrieb: Omit<typeof pv, "steuernummer" | "bundesland"> & { steuernummer: string | null; bundesland: "BY" | null }) =>
      renderToStaticMarkup(
        createElement(BetriebBearbeiten, { betrieb, firmaOhne: false, firmaLand: "BY", busy: false, run: vi.fn(), setNotice: vi.fn(), onClose: vi.fn() }),
      );
    const leer = bearbeiten(pv);
    expect(leer).toContain("Eigene Steuernummer und W-IdNr");
    expect(leer).not.toMatch(/<details[^>]* open/);
    // Auch mit der Firma als Land steht kein Bundesland da, solange keine Steuernummer eingetragen ist
    expect(leer).not.toContain("Bundesland der Steuernummer");
    const mit = bearbeiten({ ...pv, steuernummer: "198/113/10010", bundesland: "BY" });
    expect(mit).toMatch(/<details[^>]* open/);
    expect(mit).toContain("St.-Nr. 198/113/10010");
    expect(mit).toContain("Bundesland der Steuernummer von Photovoltaik");
  });

  it("nennt am Namen des Betriebs die Grenze der Anlage EÜR und öffnet den Betrieb aus dem Link zum Bearbeiten", () => {
    const karte = (offen: string | undefined) =>
      renderToStaticMarkup(
        createElement(BetriebeKarte, { betriebe: [pv, lehre], aktiv: true, firmaOhneVorsteuerabzug: false, firmaBundesland: null, offenerBetrieb: offen }),
      );
    expect(karte(undefined)).toContain("höchstens 25 Zeichen");
    expect(karte(undefined)).not.toContain("Name von Lehrtätigkeit");
    expect(karte("b-lehre")).toContain("Name von Lehrtätigkeit");
    expect(karte("b-lehre")).not.toContain("Name von Photovoltaik");
  });

  it("nennt bei einer alten KOST1 ohne Betrieb „Ohne Betrieb“, bei KOST2 nichts", () => {
    const alt = { ...kost1, id: "alt", code: "ALT", name: "Altbestand", betriebId: null } as const;
    const kost2 = { ...kost1, id: "k2", dimension: "kost2", code: "ORT", name: "Standort", betriebId: null } as const;
    const karte = renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [alt, kost2], betriebe: [pv, lehre], betriebeAktiv: true }));
    expect(karte.match(/Ohne Betrieb/g)).toHaveLength(1);
  });

  it("blendet Betrieb und Auswahl ohne eingeschaltete Betriebe aus", () => {
    const karte = renderToStaticMarkup(createElement(CostCentersCard, { costCenters: [kost1], betriebe: [pv, lehre], betriebeAktiv: false }));
    expect(karte).not.toContain("Betrieb: Photovoltaik");
    expect(karte).not.toContain("Ohne Betrieb");
    expect(karte).not.toContain(">Betrieb<");
  });
});

describe("Betriebe nur im Einzelunternehmen und e.K. (#484)", () => {
  const pv = {
    id: "b-pv",
    name: "Photovoltaik",
    einkunftsart: "gewerbe",
    isFallback: true,
    ohneVorsteuerabzug: null,
    steuernummer: null,
    bundesland: null,
    wIdnr: null,
  } as const;
  const konten = (rechtsform: "einzelunternehmen" | "ek" | "gbr" | "gmbh" | "ug") =>
    renderToStaticMarkup(
      createElement(KontenBereich, {
        ownAccounts: { accounts: [], parents: [], kontenrahmen: "SKR03" } as never,
        costCenters: [],
        betriebe: [pv],
        // Schalter gespeichert, etwa aus der Zeit vor einem Wechsel der Rechtsform
        company: { rechtsform, sphaeren: false, mehrereBetriebe: true, ohneVorsteuerabzug: false, bundesland: null },
      }),
    );

  it("bietet Schalter und Auswahl des Betriebs im Einzelunternehmen und e.K.", () => {
    for (const rechtsform of ["einzelunternehmen", "ek"] as const) {
      const bereich = konten(rechtsform);
      expect(bereich).toContain("Mehrere Betriebe erfassen");
      expect(bereich).toContain(">Photovoltaik<");
    }
  });

  it("zeigt GbR, GmbH und UG weder den Schalter noch die Auswahl des Betriebs, auch bei gespeichertem Schalter", () => {
    for (const rechtsform of ["gbr", "gmbh", "ug"] as const) {
      const bereich = konten(rechtsform);
      expect(bereich).not.toContain("Mehrere Betriebe erfassen");
      expect(bereich).not.toContain(">Photovoltaik<");
      expect(bereich).not.toContain("der Betrieb bleiben");
    }
  });
});
