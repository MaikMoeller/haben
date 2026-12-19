import { legacyOpenAt, type LegacyOpenAt, kalenderjahr, datumDeutsch } from "@haben/core";
import { isMocoOverpaid, lexDate, MOCO_WRITTEN_OFF } from "@haben/import";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import type { ReconciliationCheck } from "./umzug-abgleich.ts";

/*
 * MOCO im Abgleich je Jahr (umzug-abgleich-jahr.ts): Rechnungen, an denen mehr Zahlungen hängen als ihr Betrag. Für die
 * offenen Posten (legacy-open.ts) dazu ausgebuchte Rechnungen, deren Tag des Ausbuchens MOCO nicht nennt (mocoWriteOffUnclear).
 */

/** Je Jahr, wie viele Rechnungen aus MOCO mehr Zahlungen tragen als ihr Betrag (map.ts, isMocoOverpaid) */
export async function mocoOverpaidByYear(): Promise<Map<number, number>> {
  const rows = await db
    .select({ date: schema.lexofficeVouchers.date, gross: schema.lexofficeVouchers.gross, payment: schema.lexofficeVouchers.payment })
    .from(schema.lexofficeVouchers)
    .where(and(eq(schema.lexofficeVouchers.source, "moco"), sql`${schema.lexofficeVouchers.status} <> 'voided'`));
  const byYear = new Map<number, number>();
  for (const r of rows) {
    if (!r.payment || !isMocoOverpaid(r.gross, r.payment)) continue;
    // Kalenderjahr: Jahre im fremden System
    const year = kalenderjahr(r.date);
    byYear.set(year, (byYear.get(year) ?? 0) + 1);
  }
  return byYear;
}

/** Überzahlte Rechnungen: Das Geld ist wohl doppelt gekommen und muss erstattet oder verrechnet werden */
export function mocoOverpaidChecks(count: number | undefined): ReconciliationCheck[] {
  if (!count) return [];
  return [
    {
      ok: false,
      label: "Keine überzahlte Rechnung zu prüfen",
      detail: `${count} ${count === 1 ? "Rechnung" : "Rechnungen"} aus MOCO mit mehr Zahlungen als Rechnungsbetrag: bitte prüfen`,
    },
  ];
}

type WrittenOff = Parameters<typeof legacyOpenAt>[0] & { source: string; date: string; raw: Record<string, unknown> };

/** Tag einer Zeitangabe aus MOCO (UTC, „…Z“) in Deutschland; der Stichtag ist ein deutscher Kalendertag */
function berlinDay(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? lexDate(value) : new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(at);
}

/**
 * Ausgebuchte Rechnung (map.ts: Rest als Forderungsverlust zum Rechnungsdatum), zuletzt nach dem Stichtag geändert: Vielleicht
 * wurde sie erst danach ausgebucht und war am Stichtag noch offen. Statt still zurückzudatieren, meldet Haben den Posten mit dem
 * Rest als unklar (Entscheidung des Maintainers in #2389). null, wenn die Regel nicht greift; dann gilt die Ausbuchung wie archiviert.
 */
export function mocoWriteOffUnclear(v: WrittenOff, cutoff: string): LegacyOpenAt | null {
  if (v.source !== "moco" || v.status !== MOCO_WRITTEN_OFF || !v.payment || v.date > cutoff) return null;
  // Ohne Rest hat map.ts nichts ausgebucht; dann ist nichts unklar
  if (!v.payment.items.some((i) => i.type === "irrecoverableReceivable")) return null;
  const changed = berlinDay(v.raw.updated_at);
  if (!changed || changed <= cutoff) return null;
  // Der Forderungsverlust zählt dann wie nach dem Stichtag: offen am Stichtag ist der Rest samt späteren Zahlungen
  const items = v.payment.items.map((i) => (i.type === "irrecoverableReceivable" ? { ...i, date: changed } : i));
  const state = legacyOpenAt({ ...v, payment: { ...v.payment, items } }, cutoff);
  const day = datumDeutsch(changed);
  return { ...state, issue: `in MOCO ausgebucht, Tag unbekannt; zuletzt geändert am ${day}, nach dem Stichtag` };
}
