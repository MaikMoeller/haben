import { type Cents, lohnZahlungKonto } from "@haben/core";
import { db } from "../../db/index.ts";
import { lohnverbindlichkeitSaldo } from "../lohn/index.ts";
import { loadCompany } from "../stammdaten/index.ts";

/** Offene SV-Beiträge für den Vorschlag bei der Abbuchung der Minijob-Zentrale; nur gelesen, ohne Sperre */
export async function offeneSvBeitraege(): Promise<Cents> {
  const { kontenrahmen } = await loadCompany();
  return lohnverbindlichkeitSaldo(db, lohnZahlungKonto("sozialversicherung", kontenrahmen), kontenrahmen);
}
