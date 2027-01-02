import {
  ALLE_KUNDEN,
  ALLE_PLANPOSTEN,
  HORIZONT_KEYS,
  SZENARIO_TAGE_MAX,
  SZENARIO_TAGE_STANDARD,
  STANDARD_HORIZONT,
  type Horizont,
  type Raster,
  type Szenario,
} from "@haben/core";
import { z } from "zod";

/*
 * Adressen des Exports der Liquiditätsvorschau und des Rückblicks (#2539), nach dem Muster der BWA (bwa-auswahl.ts): Die
 * Seite baut mit `…ExportAdresse` den Link auf genau die gezeigte Ansicht, die API-Route liest ihn mit
 * `…SucheAusAbfrage` wieder ein und bricht mit null ab, wenn er nicht passt. Was nur die Seite aufklappt oder öffnet
 * (zeitraum, planposten), steht nicht darin: Die Datei enthält immer die ganze Ansicht mit allen Posten.
 */

export interface LiquiditaetExportSuche {
  horizont: Horizont;
  /** false: überfällige Forderungen nicht einrechnen */
  ueberfaellige: boolean;
  /** true: Verbindlichkeiten zum Skonto-Termin */
  skonto: boolean;
  szenario?: Szenario | undefined;
  /** Eine Planposten-ID oder alle */
  ohnePlanposten?: string | undefined;
}

export interface RueckblickExportSuche {
  /** Tag der Aufnahme; ohne ihn wählt der Server die Vorauswahl wie die Seite */
  aufnahme?: string | undefined;
  raster: Raster;
}

/** Der Link auf den Export der gezeigten Vorschau; `suche` ist die Adresse der Seite (nur die Daten, kein Dialogzustand) */
export function liquiditaetExportAdresse(
  format: "csv" | "pdf",
  suche: {
    horizont?: Horizont | undefined;
    ueberfaellige?: boolean | undefined;
    skonto?: boolean | undefined;
    szenario?: string | undefined;
    tage?: number | undefined;
    ohnePlanposten?: string | undefined;
  },
): string {
  const params = new URLSearchParams({ horizont: suche.horizont ?? STANDARD_HORIZONT });
  // Wie in der Adresse der Seite steht nur das bei, was von der Werkseinstellung abweicht
  if (suche.ueberfaellige === false) params.set("ueberfaellige", "false");
  if (suche.skonto) params.set("skonto", "true");
  if (suche.szenario) {
    params.set("szenario", suche.szenario);
    params.set("tage", String(suche.tage ?? SZENARIO_TAGE_STANDARD));
  }
  if (suche.ohnePlanposten) params.set("ohnePlanposten", suche.ohnePlanposten);
  return `/api/auswertungen/liquiditaet/${format}?${params}`;
}

/** Ein Schalter aus der Abfrage: sein Wert, undefined ohne Angabe, null wenn er nicht passt */
function schalterAusAbfrage(abfrage: URLSearchParams, name: string): "true" | "false" | undefined | null {
  const wert = abfrage.get(name);
  if (wert === null) return undefined;
  return wert === "true" || wert === "false" ? wert : null;
}

/** Das Szenario aus der Abfrage: undefined ohne, null wenn Kunde oder Tage nicht passen */
function szenarioAusAbfrage(abfrage: URLSearchParams): Szenario | undefined | null {
  const roh = abfrage.get("szenario");
  if (roh === null) return undefined;
  const kunde = z.union([z.literal(ALLE_KUNDEN), z.uuid()]).safeParse(roh);
  const tage = z
    .int()
    .check(z.gte(1), z.lte(SZENARIO_TAGE_MAX))
    .safeParse(Number(abfrage.get("tage") ?? SZENARIO_TAGE_STANDARD));
  return kunde.success && tage.success ? { kunde: kunde.data, tage: tage.data } : null;
}

/** Der wegzulassende Planposten aus der Abfrage: undefined ohne, null wenn die ID nicht passt */
function ohnePlanpostenAusAbfrage(abfrage: URLSearchParams): string | undefined | null {
  const roh = abfrage.get("ohnePlanposten");
  if (roh === null) return undefined;
  const ohne = z.union([z.literal(ALLE_PLANPOSTEN), z.uuid()]).safeParse(roh);
  return ohne.success ? ohne.data : null;
}

/** Die Auswahl aus der Abfrage einer Adresse von `liquiditaetExportAdresse`; null, wenn sie nicht passt */
export function liquiditaetSucheAusAbfrage(abfrage: URLSearchParams): LiquiditaetExportSuche | null {
  const horizont = z.enum(HORIZONT_KEYS).safeParse(abfrage.get("horizont") ?? STANDARD_HORIZONT);
  if (!horizont.success) return null;
  const ueberfaellige = schalterAusAbfrage(abfrage, "ueberfaellige");
  if (ueberfaellige === null) return null;
  const skonto = schalterAusAbfrage(abfrage, "skonto");
  if (skonto === null) return null;
  const szenario = szenarioAusAbfrage(abfrage);
  if (szenario === null) return null;
  const ohnePlanposten = ohnePlanpostenAusAbfrage(abfrage);
  if (ohnePlanposten === null) return null;
  return { horizont: horizont.data, ueberfaellige: ueberfaellige !== "false", skonto: skonto === "true", szenario, ohnePlanposten };
}

/** Der Link auf den Export des gezeigten Rückblicks: die gewählte Aufnahme und das Raster */
export function rueckblickExportAdresse(format: "csv" | "pdf", { aufnahme, raster }: { aufnahme?: string | undefined; raster: Raster }): string {
  const params = new URLSearchParams();
  if (aufnahme) params.set("aufnahme", aufnahme);
  if (raster === "monat") params.set("raster", "monat");
  const query = params.toString();
  return `/api/auswertungen/liquiditaet-rueckblick/${format}${query ? `?${query}` : ""}`;
}

/** Die Aufnahme aus der Abfrage: undefined ohne, null wenn das Datum nicht passt */
function aufnahmeAusAbfrage(abfrage: URLSearchParams): string | undefined | null {
  const roh = abfrage.get("aufnahme");
  if (roh === null) return undefined;
  const parsed = z.iso.date().safeParse(roh);
  return parsed.success ? parsed.data : null;
}

/** Die Auswahl aus der Abfrage einer Adresse von `rueckblickExportAdresse`; null, wenn sie nicht passt */
export function rueckblickSucheAusAbfrage(abfrage: URLSearchParams): RueckblickExportSuche | null {
  const aufnahme = aufnahmeAusAbfrage(abfrage);
  if (aufnahme === null) return null;
  const raster = z.enum(["woche", "monat"]).safeParse(abfrage.get("raster") ?? "woche");
  if (!raster.success) return null;
  return { aufnahme, raster: raster.data };
}
