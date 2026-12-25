import { describe, expect, it } from "vitest";
import type { KundenZeile } from "../server/modules/auswertungen/index.ts";
import { gezeigteKunden, kundenExportAdresse, kundenSucheAusAbfrage, kundenWahl, type KundenSpalte, type KundenSuche } from "./kunden-auswahl.ts";

/* Auswahl von Auswertungen › Kunden für Seite und Export (#3181) */

const zeile = (name: string, werte: Partial<KundenZeile>): KundenZeile => ({
  contactId: name,
  name,
  status: "aktiv",
  letzteRechnung: null,
  netto: 0,
  anteilBp: 0,
  vorjahrNetto: 0,
  vorjahrBelege: 0,
  anzahlRechnungen: 0,
  dauer: null,
  mahnungen: 0,
  ausgebucht: { anzahl: 0, betrag: 0 },
  ...werte,
});
const dauer = (tage: number, ueber: number, puenktlichBp: number) => ({
  anzahl: 1,
  durchschnittBisZahlung: tage,
  durchschnittUeberFaelligkeit: ueber,
  medianUeberFaelligkeit: ueber,
  puenktlichBp,
});
const kunden = [
  zeile("Ärztehaus Süd", { netto: 200, vorjahrNetto: 5, anzahlRechnungen: 1, dauer: dauer(20, 6, 0), mahnungen: 2, status: "eingeschlafen" }),
  zeile("Bergmann KG", { netto: 300, vorjahrNetto: 7, anzahlRechnungen: 3, ausgebucht: { anzahl: 1, betrag: 9 }, status: "neu" }),
  zeile("Zimmer AG", { netto: 200, vorjahrNetto: 6, anzahlRechnungen: 2, dauer: dauer(8, -7, 10_000), status: "wiederkehrend" }),
];
const namen = (filter: Parameters<typeof gezeigteKunden>[1]) => gezeigteKunden(kunden, filter).map((z) => z.name[0]);

describe("Gezeigte Kunden", () => {
  it("ohne Angabe nach Umsatz absteigend, bei gleichem Umsatz nach Name", () => {
    expect(namen({})).toEqual(["B", "Ä", "Z"]);
    expect(namen({ sort: "umsatz", dir: "auf" })).toEqual(["Ä", "Z", "B"]);
  });

  it.each<[KundenSpalte, string, string]>([
    ["name", "ZBÄ", "ÄBZ"],
    ["vorjahr", "BZÄ", "ÄZB"],
    ["rechnungen", "BZÄ", "ÄZB"],
    // Bergmann hat keine bezahlte Rechnung und steht in beiden Richtungen hinten
    ["zahlung", "ÄZB", "ZÄB"],
    ["ueber", "ÄZB", "ZÄB"],
    ["puenktlich", "ZÄB", "ÄZB"],
    ["mahnungen", "ÄBZ", "BZÄ"],
    ["ausgebucht", "BÄZ", "ÄZB"],
    ["status", "ÄZB", "BZÄ"],
  ])("nach %s: absteigend %s, aufsteigend %s", (sort, ab, auf) => {
    expect(namen({ sort, dir: "ab" }).join("")).toBe(ab);
    expect(namen({ sort, dir: "auf" }).join("")).toBe(auf);
  });

  it("jede Zahlenspalte sortiert nach ihrem eigenen Wert", () => {
    const zwei = [
      zeile("A", { netto: 8, vorjahrNetto: 9, anzahlRechnungen: 1, dauer: dauer(30, -2, 5_000), ausgebucht: { anzahl: 1, betrag: 3 } }),
      zeile("B", { netto: 2, vorjahrNetto: 4, anzahlRechnungen: 6, dauer: dauer(10, 5, 5_000), ausgebucht: { anzahl: 1, betrag: 7 } }),
    ];
    const spalten = ["vorjahr", "rechnungen", "zahlung", "ueber", "umsatz", "ausgebucht"] as const;
    const reihen = spalten.map((sort) =>
      gezeigteKunden(zwei, { sort, dir: "ab" })
        .map((z) => z.name)
        .join(""),
    );
    expect(reihen).toEqual(["AB", "BA", "AB", "BA", "AB", "BA"]);
  });

  it("filtert nach Status und Name, ohne Groß und Klein", () => {
    expect(namen({ status: "eingeschlafen" })).toEqual(["Ä"]);
    expect(namen({ suche: " ZIMMER " })).toEqual(["Z"]);
    expect(namen({ suche: "berg", status: "aktiv" })).toEqual([]);
  });
});

describe("Adresse des Exports", () => {
  it("ergibt dieselbe Auswahl und dieselben Filter wie die Seite", () => {
    const suchen: KundenSuche[] = [
      { jahr: 2026, zeitraum: "q2", schwelle: 6, status: "eingeschlafen", suche: "Müller & Söhne", sort: "vorjahr", dir: "auf" },
      { jahr: 2026, zeitraum: "frei", von: "2026-01-15", bis: "2026-02-10", suche: "2026" },
    ];
    for (const suche of suchen) {
      const wahl = kundenWahl(suche, 1);
      const zurueck = kundenSucheAusAbfrage(new URL(kundenExportAdresse(wahl, suche), "http://localhost").searchParams);
      expect(zurueck && kundenWahl(zurueck, 1)).toEqual(wahl);
      expect(zurueck).toMatchObject(suche);
    }
  });

  it("ohne Angabe das laufende Jahr mit 3 Monaten; freier Zeitraum und Wirtschaftsjahr ab Oktober", () => {
    const now = new Date("2026-11-15T12:00:00Z");
    expect(kundenWahl({}, 1, now)).toEqual({ jahr: 2026, art: "jahr", zeitraum: { von: "2026-01-01", bis: "2026-12-31" }, schwelle: 3 });
    expect(kundenWahl({}, 10, now).zeitraum).toEqual({ von: "2026-10-01", bis: "2027-09-30" });
    expect(kundenWahl({ zeitraum: "frei", von: "2026-01-15", bis: "2026-02-10" }, 1, now).zeitraum).toEqual({ von: "2026-01-15", bis: "2026-02-10" });
  });

  it("1 und 24 Monate gehen gerade noch", () => {
    expect([1, 24].map((n) => kundenSucheAusAbfrage(new URLSearchParams(`schwelle=${n}`))?.schwelle)).toEqual([1, 24]);
  });

  it.each(["schwelle=0", "schwelle=25", "schwelle=drei", "status=weg", "sort=anteil", "zeitraum=woche", "jahr=1990", `suche=${"x".repeat(101)}`])(
    "%s passt nicht",
    (abfrage) => {
      expect(kundenSucheAusAbfrage(new URLSearchParams(abfrage))).toBeNull();
    },
  );
});
