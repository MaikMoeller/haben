import { z } from "zod/mini";

/* Suchparameter der Dauerbeleg-Seite ohne @haben/core-Importe, damit die Route sie in validateSearch ohne Rechencode lädt. */

/** `?betrag=5900`: abgebuchter Betrag in Cent aus dem Bankabgleich (#4053), ungeprüft: Ein Link kann jeden Betrag nennen. Ein Unsinn zählt nicht */
export const neuerBetragSuche = z.object({ betrag: z.catch(z.optional(z.int().check(z.minimum(1), z.maximum(100_000_000_00))), undefined) });
