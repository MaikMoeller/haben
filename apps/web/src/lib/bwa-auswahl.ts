import { FORM01_ZEILEN, FORM43_ZEILEN, germanDay, wirtschaftsjahrZu, type Vergleich, type Zeitraum } from "@haben/core";
import { z } from "zod/mini";
import { ERSTES_JAHR, LETZTES_JAHR, tageZuArt } from "./jahre.ts";

/*
 * Auswahl der BWA (#1380, #1635) in der Adresse, für die Seite und den Export (/api/auswertungen/bwa/<format>) gleich: Jahr,
 * Zeitraum (jahr, q1–q4, m1–m12 wie im Kontenblatt oder „frei“ mit von und bis), Vergleich, die aufgeklappte Zeile und
 * „Leere Zeilen anzeigen“. So rechnen Seite und Datei denselben Zeitraum.
 */

const datum = z.string().check(z.regex(/^\d{4}-\d{2}-\d{2}$/));

export const bwaSuche = z.object({
  jahr: z.optional(z.int().check(z.minimum(ERSTES_JAHR), z.maximum(LETZTES_JAHR))),
  zeitraum: z.optional(z.string().check(z.regex(/^(jahr|q[1-4]|m([1-9]|1[0-2])|frei)$/))),
  von: z.optional(datum),
  bis: z.optional(datum),
  vergleich: z.optional(z.enum(["vorjahr", "vorperiode", "plan", "keiner"])),
  zeile: z.optional(z.enum([...new Set([...FORM43_ZEILEN, ...FORM01_ZEILEN])] as [string, ...string[]])),
  leer: z.optional(z.literal(1)),
});

export type BwaSuche = z.infer<typeof bwaSuche>;

export interface BwaWahl {
  jahr: number;
  art: string;
  zeitraum: Zeitraum;
  vergleich: Vergleich;
}

/** Das Jahr der Auswahl zu einem Tag: das Wirtschaftsjahr (#2880), benannt nach dem Kalenderjahr seines Endes */
export const bwaJahr = (datum: string, beginnMonat: number): number => wirtschaftsjahrZu(datum, { beginnMonat }).jahr;

/**
 * Jahr ist das Wirtschaftsjahr mit Beginn `beginnMonat`, Quartale zählen ab dessen Beginn, ein Monat ist der Kalendermonat
 * darin. Ohne Angabe: der laufende Monat im laufenden Wirtschaftsjahr, verglichen mit dem Vorjahr.
 */
export function auswahl(s: BwaSuche, beginnMonat: number, now = new Date()): BwaWahl {
  const heute = germanDay(now);
  const jahr = s.jahr ?? bwaJahr(heute, beginnMonat);
  const art = s.zeitraum ?? `m${Number(heute.slice(5, 7))}`;
  const vergleich = s.vergleich ?? "vorjahr";
  const einstellung = { beginnMonat };
  if (art === "frei" && s.von && s.bis) return { jahr, art, zeitraum: { von: s.von, bis: s.bis }, vergleich };
  return { jahr, art: art === "frei" ? "jahr" : art, zeitraum: tageZuArt(jahr, art, einstellung), vergleich };
}

/**
 * Adresse des Exports für genau die gezeigte Auswahl, ohne aufgeklappte Zeile; Jahr und Zeitraum stehen immer darin, damit die
 * Datei auch nach Mitternacht am Monatsende den gezeigten Monat enthält.
 */
export function bwaExportAdresse(format: "csv" | "pdf", { jahr, art, zeitraum, vergleich }: BwaWahl, leer: boolean): string {
  const params = new URLSearchParams({ jahr: String(jahr), zeitraum: art, vergleich });
  if (art === "frei") {
    params.set("von", zeitraum.von);
    params.set("bis", zeitraum.bis);
  }
  if (leer) params.set("leer", "1");
  return `/api/auswertungen/bwa/${format}?${params}`;
}

/**
 * Die Auswahl aus der Abfrage einer Adresse von `bwaExportAdresse`; null, wenn sie nicht passt. Zahlen kommen hier als Text,
 * anders als in der Adresse der Seite, die der Router schon umwandelt.
 */
export function bwaSucheAusAbfrage(abfrage: URLSearchParams): BwaSuche | null {
  const roh: Record<string, unknown> = Object.fromEntries([...abfrage].filter(([key]) => key !== "zeile"));
  for (const key of ["jahr", "leer"]) if (typeof roh[key] === "string" && /^\d+$/.test(roh[key])) roh[key] = Number(roh[key]);
  const s = bwaSuche.safeParse(roh);
  return s.success ? s.data : null;
}
