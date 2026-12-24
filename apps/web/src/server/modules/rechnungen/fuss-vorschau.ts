import { footerValues, type FooterValues } from "@haben/core";
import { footerColumns, legalLines } from "@haben/dokumente";
import { db } from "../../db/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { draftSeller } from "./invoice-document.ts";

/**
 * Für die Vorschau der Karte „Fußzeile“ (#1651): die automatische Fußzeile, die Pflichtangaben der Gesellschaft je
 * Angabe und die Werte der Platzhalter für die eigenen Spalten, alles aus dem Verkäufer der Belege, also mit der
 * abweichenden Postanschrift (#923), den Kontaktangaben und dem Zahlungskonto des Markenprofils (#245)
 */
export async function footerPreview(profil?: string | null): Promise<{ automatic: string[][]; legal: string[]; values: FooterValues }> {
  const seller = await draftSeller(db, await loadCompany(), { bankverbindungId: null, letterheadProfileId: profil });
  return { automatic: footerColumns(seller), legal: legalLines(seller.legalInfo), values: footerValues(seller) };
}
