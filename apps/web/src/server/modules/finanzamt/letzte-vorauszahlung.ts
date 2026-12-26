import type { Cents } from "@haben/core";
import { letzteVorauszahlungen } from "../bank/index.ts";
import type { Company } from "../stammdaten/index.ts";

/**
 * Zuletzt im Bankabgleich zugeordnete Einkommensteuer-Vorauszahlung: Vorschlag für „Bisherige Vorauszahlung je Quartal“ im
 * Antrag auf Herabsetzung (#1629). null ohne Zahlung und wenn nach den persönlichen Angaben nichts festgesetzt ist; dann
 * gilt eine frühere Zahlung nicht mehr.
 */
export async function letzteEstVorauszahlung({ taxpayer }: Pick<Company, "taxpayer">, heute: string): Promise<{ betrag: Cents; datum: string } | null> {
  if (taxpayer.keineVorauszahlungen) return null;
  const zahlung = (await letzteVorauszahlungen(heute)).find((z) => z.art === "est");
  return zahlung ? { betrag: zahlung.betrag, datum: zahlung.datum } : null;
}
