import { dunningTexts, type DunningLevel, type InvoiceDocumentType } from "@haben/core";
import { mahnstufeStandard, standardTexte } from "../stammdaten/index.ts";

/**
 * Texte je Stufe: Kopftext des Standards der Stufe als Einleitung, sein Fußtext als Schluss (#1678), sonst die Vorgabe der
 * Stufe; `profil` ist das Markenprofil der Rechnung (#245). Die Vorgabe nennt eine erhaltene Gutschrift so (#3744) und bei einer Ratenzahlung die fehlenden Raten (#4065, `raten`: wie viele).
 */
export async function mahnTexte(
  profil: string | null | undefined,
  documentType?: InvoiceDocumentType | null,
  raten?: number,
): Promise<ReturnType<typeof dunningTexts>> {
  const vorgabe = dunningTexts(documentType, raten);
  const stufe = async (level: DunningLevel) => {
    const standard = await standardTexte(mahnstufeStandard(level), profil);
    return { intro: standard.kopf || vorgabe[level].intro, closing: standard.fuss || vorgabe[level].closing };
  };
  const [eins, zwei, drei] = await Promise.all([stufe(1), stufe(2), stufe(3)]);
  return { 1: eins, 2: zwei, 3: drei };
}
