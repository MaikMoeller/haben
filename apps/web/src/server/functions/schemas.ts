import { notFound } from "@tanstack/react-router";
import { z } from "zod";
import { ERSTES_JAHR, HOECHSTENS_JAHRE, LETZTES_JAHR } from "../../lib/jahre.ts";
import { HOECHSTE_SCHWELLE } from "../../lib/kunden-auswahl.ts";
import { zeitraumFelder } from "../../lib/listen-zeitraum.ts";
import { kalenderjahr } from "@haben/core";

/** Geschäftsjahr in Eingaben der Server Functions und Download-Routen */
export const yearSchema = z.number().int().min(ERSTES_JAHR).max(LETZTES_JAHR);

// Kalenderjahr: Prüfung von Datum und Zeitraum
const datum = z.iso.date().refine((d) => kalenderjahr(d) >= ERSTES_JAHR && kalenderjahr(d) <= LETZTES_JAHR, "Jahr außerhalb des Bereichs");

/** Zeitraum der BWA in den Server Functions und im Export (/api/auswertungen/bwa/<format>) */
export const zeitraumSchema = z
  .object({ von: datum, bis: datum })
  .refine((z) => z.von <= z.bis, "Der Zeitraum endet vor seinem Beginn")
  .refine((z) => kalenderjahr(z.bis) - kalenderjahr(z.von) < HOECHSTENS_JAHRE, `Höchstens ${HOECHSTENS_JAHRE} Kalenderjahre`);

/** Auswertungen › Kunden (#3181): nach so vielen Monaten ohne Rechnung gilt ein Kunde als eingeschlafen */
export const schwelleSchema = z.number().int().min(1).max(HOECHSTE_SCHWELLE);

/** Id aus der Adresse einer Detailseite: Eine kaputte Adresse ist eine Seite, die es nicht gibt, kein Eingabefehler */
export function detailId(id: string): string {
  if (!z.uuid().safeParse(id).success) throw notFound();
  return id;
}

/** Suche einer Liste in Positionen und Texten (#2075); so lang wie das Suchfeld der Belegliste annimmt */
export const textSucheSchema = z.object({ suche: z.string().max(200) });

/** Suche, Zeitraum und Seite der Listen von Auftragsbestätigungen und Lieferscheinen; `status` kommt je Liste dazu */
export const verkaufslisteSchema = z.object({
  search: z.string().trim().max(100).optional(),
  page: z.int().min(1).max(10_000_000).optional(),
  ...zeitraumFelder,
});

/** Stand eines Entwurfs beim Festschreiben und beim Speichern davor (draft-version.ts) */
export const draftVersionSchema = z.string().regex(/^[0-9a-f]{32}$/);
/** Abzüge einer Schlussrechnung, wie das Formular sie zeigt (advance-deductions.ts): höchstens 50 Abschläge mit je drei Sätzen */
export const gezeigterAbzugSchema = z.array(z.object({ rate: z.number().int(), base: z.number().int(), tax: z.number().int() })).max(150);

/** Abgegebene Voranmeldungen, bei denen trotzdem gebucht werden soll, als periodKey (umsatzsteuer/voranmeldung-frage.ts) */
export const voranmeldungenSchema = z.object({ voranmeldungen: z.array(z.string().max(7)).max(500).optional() });
