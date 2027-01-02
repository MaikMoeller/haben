import { ALLE_KUNDEN, ALLE_PLANPOSTEN, SZENARIO_TAGE_STANDARD, STANDARD_HORIZONT } from "@haben/core";
import { describe, expect, it } from "vitest";
import { liquiditaetExportAdresse, liquiditaetSucheAusAbfrage, rueckblickExportAdresse, rueckblickSucheAusAbfrage } from "./liquiditaet-export.ts";

/* Adressen des Exports der Liquidität (#2539): dieselbe Adresse ergibt dieselbe Auswahl, Ungültiges ergibt null. */

type VorschauSuche = Parameters<typeof liquiditaetExportAdresse>[1];

/** IDs sind UUIDs, wie sie Kontakte und Planposten haben */
const KUNDE = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const PLANPOSTEN = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

describe("Adresse des Exports der Vorschau", () => {
  it("Horizont immer, Abweichendes dazu, Szenario mit Tagen, Planposten", () => {
    expect(liquiditaetExportAdresse("csv", {})).toBe(`/api/auswertungen/liquiditaet/csv?horizont=${STANDARD_HORIZONT}`);
    expect(liquiditaetExportAdresse("pdf", { horizont: "4w", ueberfaellige: false, skonto: true })).toBe(
      "/api/auswertungen/liquiditaet/pdf?horizont=4w&ueberfaellige=false&skonto=true",
    );
    expect(liquiditaetExportAdresse("csv", { szenario: ALLE_KUNDEN, tage: 14, ohnePlanposten: ALLE_PLANPOSTEN })).toBe(
      `/api/auswertungen/liquiditaet/csv?horizont=${STANDARD_HORIZONT}&szenario=alle&tage=14&ohnePlanposten=alle`,
    );
    // Ohne Tage-Angabe steht der Standard darin, damit die Datei dasselbe rechnet wie die Seite
    expect(liquiditaetExportAdresse("csv", { szenario: KUNDE })).toContain(`tage=${SZENARIO_TAGE_STANDARD}`);
  });

  it("die Abfrage ergibt dieselbe Auswahl; was nur die Seite aufklappt oder öffnet, zählt nicht", () => {
    const faelle: VorschauSuche[] = [
      {},
      { horizont: "12m", ueberfaellige: false, skonto: true },
      { szenario: ALLE_KUNDEN, tage: 30 },
      { ohnePlanposten: PLANPOSTEN },
      { horizont: "6m", szenario: KUNDE, tage: 7, ohnePlanposten: ALLE_PLANPOSTEN, ueberfaellige: false },
    ];
    for (const suche of faelle) {
      const abfrage = new URL(liquiditaetExportAdresse("csv", suche), "http://localhost").searchParams;
      abfrage.set("zeitraum", "2026-12-01");
      abfrage.set("planposten", "neu");
      expect(liquiditaetSucheAusAbfrage(abfrage)).toEqual({
        horizont: suche.horizont ?? STANDARD_HORIZONT,
        ueberfaellige: suche.ueberfaellige ?? true,
        skonto: suche.skonto ?? false,
        szenario: suche.szenario ? { kunde: suche.szenario, tage: suche.tage ?? SZENARIO_TAGE_STANDARD } : undefined,
        ohnePlanposten: suche.ohnePlanposten,
      });
    }
  });

  it("eine Abfrage, die nicht passt, ergibt null", () => {
    expect(liquiditaetSucheAusAbfrage(new URLSearchParams("horizont=99"))).toBeNull();
    expect(liquiditaetSucheAusAbfrage(new URLSearchParams("ueberfaellige=vier"))).toBeNull();
    expect(liquiditaetSucheAusAbfrage(new URLSearchParams("skonto=1"))).toBeNull();
    expect(liquiditaetSucheAusAbfrage(new URLSearchParams("szenario=kein-kunde"))).toBeNull();
    expect(liquiditaetSucheAusAbfrage(new URLSearchParams("szenario=alle&tage=0"))).toBeNull();
    expect(liquiditaetSucheAusAbfrage(new URLSearchParams("szenario=alle&tage=999"))).toBeNull();
    expect(liquiditaetSucheAusAbfrage(new URLSearchParams("ohnePlanposten=weg"))).toBeNull();
  });
});

describe("Adresse des Exports des Rückblicks", () => {
  it("Aufnahme und Raster nur, wenn gewählt", () => {
    expect(rueckblickExportAdresse("csv", { raster: "woche" })).toBe("/api/auswertungen/liquiditaet-rueckblick/csv");
    expect(rueckblickExportAdresse("pdf", { aufnahme: "2026-11-16", raster: "monat" })).toBe(
      "/api/auswertungen/liquiditaet-rueckblick/pdf?aufnahme=2026-11-16&raster=monat",
    );
  });

  it("die Abfrage ergibt dieselbe Auswahl", () => {
    const abfrage = new URL(rueckblickExportAdresse("csv", { aufnahme: "2026-11-16", raster: "monat" }), "http://localhost").searchParams;
    expect(rueckblickSucheAusAbfrage(abfrage)).toEqual({ aufnahme: "2026-11-16", raster: "monat" });
    expect(rueckblickSucheAusAbfrage(new URLSearchParams())).toEqual({ aufnahme: undefined, raster: "woche" });
  });

  it("eine Abfrage, die nicht passt, ergibt null", () => {
    expect(rueckblickSucheAusAbfrage(new URLSearchParams("aufnahme=kein-datum"))).toBeNull();
    expect(rueckblickSucheAusAbfrage(new URLSearchParams("aufnahme=2026-13-01"))).toBeNull();
    expect(rueckblickSucheAusAbfrage(new URLSearchParams("raster=jahr"))).toBeNull();
  });
});
