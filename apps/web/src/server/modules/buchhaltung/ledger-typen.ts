import type { PostingLine } from "@haben/core";
import type { schema } from "../../db/index.ts";
import type { Company } from "../stammdaten/index.ts";

/**
 * Was eine Buchung von den Firmendaten braucht; der Tag der Regelbesteuerung bestimmt den Stand am Buchungstag mit (#2772), der
 * Beginnmonat das Wirtschaftsjahr, in dem sie liegt (#2880)
 */
export const BOOKS = ["kontenrahmen", "rechtsform", "versteuerung", "kleinunternehmer", "regelbesteuerungAb", "wirtschaftsjahrBeginn"] as const;
export type Books = Pick<Company, (typeof BOOKS)[number]> & Partial<Pick<Company, "bilanzAbJahr" | "bilanzEinstieg">>;

export interface Posting {
  date: string;
  description: string;
  sourceType: (typeof schema.journalEntries.$inferInsert)["sourceType"];
  sourceId: string;
  /** Storno: die aufgehobene Buchung */
  reversesId?: string | null;
  gbrPartnerNumber?: number | null;
  lines: PostingLine[];
}
