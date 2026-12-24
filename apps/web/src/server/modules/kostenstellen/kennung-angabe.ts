import { z } from "zod";

/** Kennung einer Kostenstelle in den Angaben der REST-API; leer gilt wie nicht angegeben, etwa bei einem leeren Platzhalter der Quelle */
export const kennungAngabe = (beschreibung: string) => z.string().trim().max(36).optional().describe(beschreibung);
