import { sondervorauszahlungFor, type Cents } from "@haben/core";
import { and, desc, eq, lte } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { loadDauerfrist } from "../umsatzsteuer/index.ts";

/** Kz 83 und Kz 64 einer gesendeten oder vermerkten Voranmeldung; Kz 64 leer (vor 0495) zählt als 0 */
export type GesendeteAnmeldung = { kz83: Cents; kz64: Cents };

/**
 * Die zuletzt gesendete Voranmeldung je Monat eines Jahres (bei Berichtigungen die berichtigte). Mit `bis` nur die bis
 * dahin gesendeten oder vermerkten: So rechnet der Abgleich nach, welche Vorauszahlungen beim Vermerk einer
 * Umsatzsteuererklärung bekannt waren (#1231).
 */
export async function zuletztGesendet(year: number, bis?: Date): Promise<Map<number, GesendeteAnmeldung>> {
  const v = schema.vatReturns;
  const sent = await db
    .select({ month: v.month, kz83: v.kz83, kz64: v.kz64 })
    .from(v)
    .where(and(eq(v.year, year), eq(v.status, "sent"), bis ? lte(v.sentAt, bis) : undefined))
    .orderBy(desc(v.sentAt));
  const latest = new Map<number, GesendeteAnmeldung>();
  for (const row of sent) if (!latest.has(row.month)) latest.set(row.month, { kz83: row.kz83, kz64: row.kz64 ?? 0 });
  return latest;
}

/**
 * Summe der Kz 64 der zuletzt gesendeten Voranmeldungen: Was dort schon als Berichtigung nach § 15a gemeldet ist, gehört
 * auch in die Erklärung, die alle Berichtigungen des Jahres enthält (#3144).
 */
export function kz64DerVoranmeldungen(latest: ReadonlyMap<number, GesendeteAnmeldung>): Cents {
  return [...latest.values()].reduce((s, a) => s + a.kz64, 0);
}

/**
 * Vorauszahlungssoll einschließlich der Sondervorauszahlung: Um sie ist die Voranmeldung für Dezember gemindert (Kz 39).
 * Quelle: ELSTER-Anleitung USt 2025, Zeile 119 (einschließlich Sondervorauszahlung, unabhängig vom tatsächlichen Geldfluss).
 * https://www.elster.de/eportal/helpGlobal?themaGlobal=help_ust_ufa_50_2025
 */
export async function vorauszahlungssoll(year: number, latest: ReadonlyMap<number, GesendeteAnmeldung>): Promise<Cents> {
  return [...latest.values()].reduce((s, a) => s + a.kz83, 0) + sondervorauszahlungFor(await loadDauerfrist(), year);
}
