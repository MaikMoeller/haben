import type { Zeitraum } from "@haben/core";
import { z } from "zod/mini";
import { auswahl, bwaSuche } from "./bwa-auswahl.ts";

/*
 * Fahrzeug und Zeitraum des Fahrtenbuchs (#1092) in der Adresse, für die Seite und den Download (/api/fahrtenbuch/<format>)
 * gleich. Einen Zweck hat ein Fahrzeug nicht: Welcher Zeitraum zählt, etwa drei Monate für den Nachweis der betrieblichen
 * Nutzung oder ein ganzes Jahr, wählt man erst hier.
 */

/** Höchster Kilometerstand, im Formular und im Schema */
export const MAX_KM = 9_999_999;
/** Zeichen für Ziel, Zweck, Umweg und Geschäftspartner, im Formular und im Schema */
export const MAX_TEXT = 300;
/** Höchster Betrag je Kostenfeld beim Privatanteil: 10 Mio. € */
export const MAX_COST = 1_000_000_000;

const { jahr, zeitraum, von, bis } = bwaSuche.shape;

export const fahrtenbuchSuche = z.object({ fahrzeug: z.optional(z.uuid()), jahr, zeitraum, von, bis });
export type FahrtenbuchSuche = z.infer<typeof fahrtenbuchSuche>;

export interface FahrtenbuchWahl {
  jahr: number;
  art: string;
  zeitraum: Zeitraum;
}

/** Ohne Angabe das laufende Wirtschaftsjahr */
export function fahrtenbuchWahl(s: FahrtenbuchSuche, beginnMonat: number, now = new Date()): FahrtenbuchWahl {
  const wahl = auswahl({ jahr: s.jahr, zeitraum: s.zeitraum ?? "jahr", von: s.von, bis: s.bis }, beginnMonat, now);
  return { jahr: wahl.jahr, art: wahl.art, zeitraum: wahl.zeitraum };
}

/** Adresse des Downloads für das gezeigte Fahrzeug und den gezeigten Zeitraum */
export function fahrtenbuchDateiAdresse(format: "csv" | "pdf", fahrzeug: string, { jahr, art, zeitraum }: FahrtenbuchWahl): string {
  const params = new URLSearchParams({ fahrzeug, jahr: String(jahr), zeitraum: art });
  if (art === "frei") {
    params.set("von", zeitraum.von);
    params.set("bis", zeitraum.bis);
  }
  return `/api/fahrtenbuch/${format}?${params}`;
}

/** Die Auswahl aus der Abfrage einer Adresse von `fahrtenbuchDateiAdresse`; null, wenn sie nicht passt oder kein Fahrzeug nennt */
export function fahrtenbuchSucheAusAbfrage(abfrage: URLSearchParams): (FahrtenbuchSuche & { fahrzeug: string }) | null {
  const roh: Record<string, unknown> = Object.fromEntries(abfrage);
  if (typeof roh.jahr === "string" && /^\d+$/.test(roh.jahr)) roh.jahr = Number(roh.jahr);
  const s = fahrtenbuchSuche.safeParse(roh);
  return s.success && s.data.fahrzeug ? { ...s.data, fahrzeug: s.data.fahrzeug } : null;
}
