import { ertragElternDerRechnung, type OutgoingTaxDetails, type TaxTreatment } from "@haben/core";
import type { OwnAccountChoice } from "../components/EigenesKontoWahl.tsx";
import { istAnzahlung } from "./marken-kostenstellen.ts";

/** Was außer dem Steuersatz über das Erlöskonto einer Position entscheidet */
export interface Erloesart {
  taxTreatment: TaxTreatment;
  taxDetails: OutgoingTaxDetails | null;
  variant: "abschlag" | "schluss" | null;
  advanceType: "anzahlung" | "teilleistung" | null;
}

/**
 * Elternkonto der eigenen Erlöskonten (#1281), die eine Position nehmen darf; null, wo der Server keins annimmt
 * (rechnungen/rechnungs-erloeskonten.ts): Anzahlung, Verkauf einer Anlage und Behandlungen mit eigener Kennzahl.
 */
export function erloeskontoEltern(art: Erloesart, taxRate: number): string | null {
  if (istAnzahlung(art) || art.taxDetails?.assetDisposal) return null;
  return ertragElternDerRechnung(art.taxTreatment, taxRate);
}

/** Nach einem Wechsel von Satz oder Behandlung bucht die Position ohne passendes Konto auf das eingebaute */
export function mitPassendemErloeskonto<L extends { taxRate: number; ownAccountId?: string | null | undefined; kaution?: boolean }>(
  line: L,
  konten: readonly OwnAccountChoice[],
  art: Erloesart,
): L {
  if (line.kaution) return line.ownAccountId ? { ...line, ownAccountId: null } : line;
  const eltern = erloeskontoEltern(art, line.taxRate);
  return !line.ownAccountId || konten.some((k) => k.id === line.ownAccountId && k.parentCategory === eltern) ? line : { ...line, ownAccountId: null };
}
