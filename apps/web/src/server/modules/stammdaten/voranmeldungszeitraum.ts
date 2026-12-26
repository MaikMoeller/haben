import type { VatFrequencySetting } from "@haben/core";
import { db, schema, type Db, type Tx } from "../../db/index.ts";

/** Eingestellte Voranmeldungszeiträume je Jahr (§ 18 Abs. 2 UStG); geändert werden sie im Modul umsatzsteuer (zeitraum.ts) */
export async function loadFrequencies(q: Db | Tx = db): Promise<VatFrequencySetting[]> {
  return q
    .select({ year: schema.vatFrequencies.year, fromMonth: schema.vatFrequencies.fromMonth, frequency: schema.vatFrequencies.frequency })
    .from(schema.vatFrequencies)
    .orderBy(schema.vatFrequencies.year, schema.vatFrequencies.fromMonth);
}
