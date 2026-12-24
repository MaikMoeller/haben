import { betriebeAktiv } from "@haben/core";
import { and, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { betriebeDesJahres } from "../auswertungen/index.ts";
import { listBetriebe, type Betrieb } from "../kostenstellen/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { AnnualError } from "./fehler.ts";

/*
 * Wen eine Abgabe der Anlage EÜR betrifft (#484, Stufe 3-5): Mit eingeschalteten Betrieben geht sie je Betrieb raus, sonst gemeinsam
 * für die Firma. Ein Jahr bleibt bei dem, womit es begonnen hat: Liegt eine gemeinsame Abgabe vor (auch aus der Zeit vor den Betrieben),
 * bleibt das Jahr gemeinsam; liegt eine je Betrieb vor, bleibt es je Betrieb, auch wenn die Betriebe danach ausgeschaltet wurden.
 */

/** Bedingung auf die Abgaben eines Betriebs; null: die gemeinsame Abgabe ohne Betrieb */
export const imBetrieb = (betriebId: string | null): SQL =>
  betriebId === null ? isNull(schema.annualSubmissions.betriebId) : eq(schema.annualSubmissions.betriebId, betriebId);

/** Ob die Anlage EÜR des Jahres je Betrieb geht (`jeBetrieb`) oder gemeinsam abgegeben ist (`gemeinsam`) */
export async function euerAbgabeModus(year: number): Promise<{ gemeinsam: boolean; jeBetrieb: boolean }> {
  const s = schema.annualSubmissions;
  const abgaben = await db
    .selectDistinct({ betriebId: s.betriebId })
    .from(s)
    .where(and(eq(s.form, "euer"), eq(s.year, year), eq(s.ok, true), inArray(s.kind, ["send", "vermerk"])));
  const gemeinsam = abgaben.some((a) => a.betriebId === null);
  return { gemeinsam, jeBetrieb: !gemeinsam && (abgaben.length > 0 || betriebeAktiv(await loadCompany())) };
}

/**
 * Der Betrieb, für den eine Jahreserklärung abgegeben wird, oder null für die Firma (Umsatzsteuer, gemeinsame Anlage EÜR);
 * Fehler bei falscher Angabe
 */
export async function abgabeBetrieb(form: string, year: number, betriebId: string | undefined): Promise<Betrieb | null> {
  if (form !== "euer") {
    if (betriebId !== undefined) throw new AnnualError("Nur die Anlage EÜR geht je Betrieb.");
    return null;
  }
  const { gemeinsam, jeBetrieb } = await euerAbgabeModus(year);
  if (gemeinsam) {
    if (betriebId !== undefined) throw new AnnualError(`Die Anlage EÜR ${year} ist gemeinsam für alle Betriebe abgegeben und bleibt gemeinsam.`);
    return null;
  }
  if (!jeBetrieb) {
    if (betriebId !== undefined) throw new AnnualError("Mehrere Betriebe sind nicht eingeschaltet.");
    return null;
  }
  if (betriebId === undefined) throw new AnnualError("Mit mehreren Betrieben geht die Anlage EÜR je Betrieb; bitte den Betrieb angeben.");
  const betrieb = (await listBetriebe()).find((b) => b.id === betriebId);
  if (!betrieb) throw new AnnualError("Betrieb nicht gefunden.");
  if (!(await betriebeDesJahres(db, year)).has(betriebId))
    throw new AnnualError(`${betrieb.name} hat für ${year} keine Anlage EÜR: Er hat in dem Jahr keine Werte.`);
  return betrieb;
}
