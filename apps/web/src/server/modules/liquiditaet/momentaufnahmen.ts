import { addMonthsAnchored, aufnahmeWoche, momentaufnahme } from "@haben/core";
import { eq, lt } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { kontostaende } from "./konten.ts";
import { liquiditaetsvorschau } from "./vorschau.ts";

/*
 * Wöchentliche Momentaufnahme der Vorschau (#2539) für den Rückblick. Nur der Zeitplaner schreibt sie, nicht der Aufruf
 * der Seite: Ansehen ändert nichts, auch nicht bei der Steuerberatung.
 */

const ACTOR = "system:liquiditaet";
const AUFBEWAHREN_MONATE = 24;
const t = schema.liquiditySnapshots;

/** Löscht Aufnahmen, die älter als zwei Jahre sind, und legt die der laufenden Woche an, wenn sie fehlt */
export async function runDueMomentaufnahme(heute: string): Promise<{ aufgenommen: boolean; geloescht: number }> {
  return { geloescht: await alteLoeschen(heute), aufgenommen: await aufnehmen(heute) };
}

async function alteLoeschen(heute: string): Promise<number> {
  const alt = lt(t.date, addMonthsAnchored(heute, -AUFBEWAHREN_MONATE, Number(heute.slice(8, 10))));
  return withActor(ACTOR, async (tx) => (await tx.delete(t).where(alt).returning({ id: t.id })).length);
}

async function aufnehmen(heute: string): Promise<boolean> {
  const vorhanden = await db
    .select({ id: t.id })
    .from(t)
    .where(eq(t.week, aufnahmeWoche(heute)));
  if (vorhanden.length > 0) return false;
  // Ohne bekannten Kontostand wäre der Start 0 € geraten; vor der Vorschau geprüft, weil der Job stündlich wieder fragt
  if (!(await kontostaende(heute)).bekannt) return false;
  const { vorschau, konten } = await liquiditaetsvorschau(heute, "13w");
  const { datum, start, tage, wochen } = momentaufnahme(vorschau);
  const neu = await withActor(ACTOR, (tx) =>
    tx
      .insert(t)
      .values({ date: datum, week: aufnahmeWoche(datum), startBalance: start, accountIds: konten.bestandIds, dailyBalances: tage, weeks: wochen })
      .onConflictDoNothing({ target: t.week })
      .returning({ id: t.id }),
  );
  return neu.length > 0;
}
