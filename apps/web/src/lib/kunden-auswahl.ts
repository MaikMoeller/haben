import { EINGESCHLAFEN_NACH_MONATEN, KUNDEN_STATUS, type Zeitraum } from "@haben/core";
import { z } from "zod/mini";
import type { KundenZeile } from "../server/modules/auswertungen/index.ts";
import { auswahl, bwaSuche } from "./bwa-auswahl.ts";

/*
 * Auswahl von Auswertungen › Kunden (#3181) in der Adresse, für die Seite und den Export (/api/auswertungen/kunden/csv)
 * gleich: Zeitraum wie in der BWA, Schwelle für „eingeschlafen“, Filter und Sortierung. So stehen in der Datei dieselben
 * Zeilen in derselben Reihenfolge wie in der Tabelle.
 */

/** Schlüssel der Rechnungen ohne Kontakt, sonst steht dort die Kontakt-ID */
export const OHNE_KONTAKT = "ohne";

/** Zahlen der Rangliste, die zu ihren Rechnungen führen; „zahlung“ sind die drei Spalten der Zahlungsdauer */
export const KUNDEN_ZAHLEN = ["umsatz", "vorjahr", "rechnungen", "zahlung", "mahnungen", "ausgebucht"] as const;
export type KundenZahl = (typeof KUNDEN_ZAHLEN)[number];

export const KUNDEN_SPALTEN = ["name", "umsatz", "vorjahr", "rechnungen", "zahlung", "ueber", "puenktlich", "mahnungen", "ausgebucht", "status"] as const;
export type KundenSpalte = (typeof KUNDEN_SPALTEN)[number];

export const HOECHSTE_SCHWELLE = 24;

const { jahr, zeitraum, von, bis } = bwaSuche.shape;

export const kundenSuche = z.object({
  jahr,
  zeitraum,
  von,
  bis,
  schwelle: z.optional(z.int().check(z.minimum(1), z.maximum(HOECHSTE_SCHWELLE))),
  status: z.optional(z.enum(KUNDEN_STATUS)),
  /** Der Router liest `?suche=2026` als Zahl */
  suche: z.optional(z.pipe(z.pipe(z.union([z.string(), z.number()]), z.transform(String)), z.string().check(z.maxLength(100)))),
  sort: z.optional(z.enum(KUNDEN_SPALTEN)),
  dir: z.optional(z.enum(["auf", "ab"])),
  /** Aufgeklappte Rechnungen: Kunde und Zahl */
  kunde: z.optional(z.union([z.uuid(), z.literal(OHNE_KONTAKT)])),
  zahl: z.optional(z.enum(KUNDEN_ZAHLEN)),
});

export type KundenSuche = z.infer<typeof kundenSuche>;
export type KundenFilter = Pick<KundenSuche, "status" | "suche" | "sort" | "dir">;

export interface KundenWahl {
  jahr: number;
  art: string;
  zeitraum: Zeitraum;
  schwelle: number;
}

/** Ohne Angabe das laufende Wirtschaftsjahr */
export function kundenWahl(s: KundenSuche, beginnMonat: number, now = new Date()): KundenWahl {
  const wahl = auswahl({ jahr: s.jahr, zeitraum: s.zeitraum ?? "jahr", von: s.von, bis: s.bis }, beginnMonat, now);
  return { jahr: wahl.jahr, art: wahl.art, zeitraum: wahl.zeitraum, schwelle: s.schwelle ?? EINGESCHLAFEN_NACH_MONATEN };
}

/** Namen beginnen vorn im Alphabet, der Status in der Folge der Filter (Neu bis Eingeschlafen), Zahlen mit der größten */
export const ersteRichtung = (spalte: KundenSpalte): "auf" | "ab" => (spalte === "name" || spalte === "status" ? "auf" : "ab");

/** Wert zum Sortieren; null (keine bezahlte Rechnung) steht in beiden Richtungen hinten */
function sortierwert(z: KundenZeile, spalte: KundenSpalte): number | null {
  switch (spalte) {
    case "umsatz":
      return z.netto;
    case "vorjahr":
      return z.vorjahrNetto;
    case "rechnungen":
      return z.anzahlRechnungen;
    case "zahlung":
      return z.dauer?.durchschnittBisZahlung ?? null;
    case "ueber":
      return z.dauer?.durchschnittUeberFaelligkeit ?? null;
    case "puenktlich":
      return z.dauer?.puenktlichBp ?? null;
    case "mahnungen":
      return z.mahnungen;
    case "ausgebucht":
      return z.ausgebucht.betrag;
    case "status":
      return KUNDEN_STATUS.indexOf(z.status);
    case "name":
      return 0;
  }
}

/** Die Zeilen der Tabelle: gefiltert und sortiert, bei gleichem Wert nach Name; ohne Angabe nach Umsatz */
export function gezeigteKunden(zeilen: readonly KundenZeile[], { status, suche, sort = "umsatz", dir = ersteRichtung(sort) }: KundenFilter): KundenZeile[] {
  const text = suche?.trim().toLowerCase() ?? "";
  const richtung = dir === "auf" ? 1 : -1;
  const nachName = (a: KundenZeile, b: KundenZeile) => a.name.localeCompare(b.name, "de") || a.contactId.localeCompare(b.contactId);
  return zeilen
    .filter((z) => (!status || z.status === status) && z.name.toLowerCase().includes(text))
    .sort((a, b) => {
      if (sort === "name") return richtung * nachName(a, b);
      const [wertA, wertB] = [sortierwert(a, sort), sortierwert(b, sort)];
      if (wertA === null || wertB === null) return Number(wertA === null) - Number(wertB === null) || nachName(a, b);
      return richtung * (wertA - wertB) || nachName(a, b);
    });
}

/** Adresse des Exports für genau die gezeigte Tabelle; Jahr und Zeitraum stehen immer darin (wie `bwaExportAdresse`) */
export function kundenExportAdresse({ jahr, art, zeitraum, schwelle }: KundenWahl, filter: KundenFilter): string {
  const params = new URLSearchParams({ jahr: String(jahr), zeitraum: art, schwelle: String(schwelle) });
  if (art === "frei") {
    params.set("von", zeitraum.von);
    params.set("bis", zeitraum.bis);
  }
  for (const key of ["status", "suche", "sort", "dir"] as const) if (filter[key]) params.set(key, filter[key]);
  return `/api/auswertungen/kunden/csv?${params}`;
}

/** Die Auswahl aus der Abfrage einer Adresse von `kundenExportAdresse`; null, wenn sie nicht passt */
export function kundenSucheAusAbfrage(abfrage: URLSearchParams): KundenSuche | null {
  const roh: Record<string, unknown> = Object.fromEntries(abfrage);
  for (const key of ["jahr", "schwelle"]) if (typeof roh[key] === "string" && /^\d+$/.test(roh[key])) roh[key] = Number(roh[key]);
  const s = kundenSuche.safeParse(roh);
  return s.success ? s.data : null;
}
