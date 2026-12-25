import { z } from "zod/mini";

/**
 * Text eines Filters in der Adresse (`suche`, `konto`): Der Router liest `?konto=1200` als Zahl, wenn jemand die
 * Adresse von Hand schreibt oder ein Link sie so baut; sie gilt dann als Text, statt die Seite scheitern zu lassen.
 * Eigene Datei ohne Komponenten: Suchparameter lädt jede Seite beim Start (scripts/startcode).
 */
export const textInAdresse = (pruefung: z.ZodMiniString<string>) => z.pipe(z.pipe(z.union([z.string(), z.number()]), z.transform(String)), pruefung);
