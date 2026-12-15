import { db, schema } from "../../db/index.ts";
import { knownAccounts } from "../buchhaltung/index.ts";
import { refreshOwnAccountNames } from "../eigene-konten/index.ts";
import { loadCompany } from "../stammdaten/index.ts";

/** Der einmal geprüfte Einstieg bleibt mit Beständen und Übergangskorrekturen nachlesbar. */
export async function bilanzBeginnStand() {
  const [company, eintraege] = await Promise.all([loadCompany(), db.select().from(schema.accountingTransitions).limit(1)]);
  await refreshOwnAccountNames(db);
  return { company, names: knownAccounts(company.kontenrahmen), beginn: eintraege[0] ?? null };
}
