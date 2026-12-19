import { kleinunternehmerFuerLeistungstag, type TaxTreatment } from "@haben/core";
import type { Db, Tx } from "../../db/index.ts";
import { kleinunternehmerStand } from "../stammdaten/index.ts";

/**
 * Fällt die Leistung unter § 19 UStG? Gefragt, wenn die Firma heute Kleinunternehmer ist oder die Rechnung § 19 wählt:
 * Umsätze vor dem Übergang zur Regelbesteuerung fallen weiter unter § 19 Abs. 1 (Abschn. 19.7 Abs. 1 Satz 1 UStAE, #2014),
 * bei einem Wechsel mitten im Jahr nicht (Satz 2 und 3); Umsätze vor dem Übergang zu § 19 unterliegen der
 * Regelbesteuerung (Abs. 5 Satz 1, #2938). Sonst undefined, dann prüft `outgoingTaxIssues` nach dem Stand heute. Den
 * Leistungstag bestimmt der Aufrufer (`leistungsdatum`, beim Rechnungsaustausch der des Originals); der Stand kommt aus dem
 * Verlauf der Firmendaten samt „Regelbesteuerung ab“ (#2772), je Kalenderjahr (`kleinunternehmerFuerLeistungstag`).
 */
export async function kleinunternehmerAmLeistungstag(
  heute: { kleinunternehmer: boolean },
  taxTreatment: TaxTreatment,
  leistungstag: string,
  q: Db | Tx,
): Promise<boolean | undefined> {
  if (!heute.kleinunternehmer && taxTreatment !== "kleinunternehmer") return undefined;
  return kleinunternehmerFuerLeistungstag(await kleinunternehmerStand(q), leistungstag);
}
