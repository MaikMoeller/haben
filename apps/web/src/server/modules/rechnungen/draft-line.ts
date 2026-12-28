import {
  arbeitsanteilProblem,
  arbeitsanteilSchema,
  discountSchema,
  invoiceLineInputSchema,
  ITEM_NUMBER_MAX,
  LINE_DESCRIPTION_MAX,
  LINE_DETAIL_MAX,
  QUOTE_LINE_KINDS,
} from "@haben/core";
import { z } from "zod";

/**
 * Position mit der mehrzeiligen Beschreibung unter der Bezeichnung; gleich für Rechnung, Angebot und wiederkehrende
 * Rechnung. Eigene Datei ohne weitere Abhängigkeiten: quote-draft-schema.ts und recurring.ts bauen ihre Schemas beim Laden daraus,
 * auch wenn ein anderes Modul der Rechnungen über einen Importkreis noch nicht fertig geladen ist.
 */
export const draftLineSchema = z.object({
  ...invoiceLineInputSchema.shape,
  detail: z.string().trim().max(LINE_DETAIL_MAX).default(""),
  /** Artikelnummer des Verkäufers (BT-155), aus dem Artikel kopiert; so lang wie im Katalog (#388) */
  itemNumber: z.string().trim().max(ITEM_NUMBER_MAX, `Artikelnummer höchstens ${ITEM_NUMBER_MAX} Zeichen`).default(""),
  /** Arbeits-, Maschinen- und Fahrtkosten (§ 35a EStG); ihr Anteil steht unter den Summen (#712) */
  arbeitskosten: z.boolean().default(false),
  /** Nur dieser Teil der Position ist Arbeit (#3620); null = die ganze. Ob er zu Kennzeichen und Preis passt, prüft arbeitsanteilProblem */
  arbeitsanteil: z.nullable(arbeitsanteilSchema).default(null),
  /** Überschrift über der Position (#2084); leer = keine */
  heading: z.string().trim().max(LINE_DESCRIPTION_MAX, `Überschrift höchstens ${LINE_DESCRIPTION_MAX} Zeichen`).default(""),
  /** Textzeile nach der Position (#1210); leer = keine */
  textAfter: z.string().trim().max(LINE_DETAIL_MAX, `Textzeile höchstens ${LINE_DETAIL_MAX} Zeichen`).default(""),
  /** Zwischensumme nach der Position (#2084) */
  subtotalAfter: z.boolean().default(false),
  /** Einzelpreis, Betrag und Rabatt auf dem Blatt leer; die E-Rechnung nennt die Position in einer Pauschale (#2084) */
  hidePrice: z.boolean().default(false),
});

/** An der Liste der Positionen (superRefine): je Position ein Arbeitsanteil, der nicht zu Kennzeichen oder Einzelpreis passt */
export function arbeitsanteilIssues(lines: readonly Parameters<typeof arbeitsanteilProblem>[0][], ctx: z.RefinementCtx) {
  lines.forEach((line, i) => {
    const problem = arbeitsanteilProblem(line);
    if (problem) ctx.addIssue({ code: "custom", message: `Position ${i + 1}: ${problem}`, path: [i, "arbeitsanteil"] });
  });
}

/** Überschrift, Textzeile (#1210), Zwischensumme und ausgeblendeter Preis einer Position für einen neuen Entwurf (#2084); alte Vorlagen haben sie nicht */
export const lineLayout = (line: { heading?: string; textAfter?: string | null; subtotalAfter?: boolean; hidePrice?: boolean }) => ({
  heading: line.heading ?? "",
  textAfter: line.textAfter ?? "",
  subtotalAfter: line.subtotalAfter ?? false,
  hidePrice: line.hidePrice ?? false,
});

export const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);

/** Position einer Rechnung mit Positionsrabatt (Prozent oder Betrag im Preismodus); wiederkehrende Rechnungen haben keinen */
const rabattiertePosition = draftLineSchema.extend({ discount: z.nullable(discountSchema).default(null) });

export const invoiceDraftLineSchema = rabattiertePosition.extend({
  kost1Id: z.uuid().nullable().optional(),
  kost2Id: z.uuid().nullable().optional(),
  /** Eigenes Erlöskonto (#1281); ohne Angabe bucht die Position auf das Standardkonto */
  ownAccountId: z.uuid().nullable().optional(),
});

/** Position eines Angebots: dazu optional oder Alternative zur Hauptposition davor (null = normale Position) und das Bild des Artikels */
export const quoteDraftLineSchema = rabattiertePosition.extend({
  kind: z.enum(QUOTE_LINE_KINDS).nullable().default(null),
  /** SHA-256 des Bilds, aus dem Artikel kopiert (#3342); null = keins */
  imageSha256: sha256Schema.nullable().default(null),
  /** Das Bild bleibt an der Position, steht aber nicht auf dem Blatt */
  hideImage: z.boolean().default(false),
});
