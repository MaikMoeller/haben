import { formatEuro, kz83Rundung, periodLabel, type Cents, type VatPeriod } from "@haben/core";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { berechnet } from "./vat.ts";

/*
 * Gesendete Voranmeldungen gegen die Rechnung aus dem Journal (#1116): Was gesendet ist, steht in vat_returns; rechnet
 * Haben den Zeitraum heute anders, hat eine Buchung oder eine Codeänderung ein angemeldetes Jahr still verändert. Je
 * Zeitraum zählt die zuletzt gesendete Anmeldung (auch eine Berichtigung). Bei von Hand überschriebenen Kennzahlen
 * (source „manuell“) wird mit den beim Speichern berechneten Werten verglichen (`computed`), nicht mit den gesendeten.
 * Kz 48 gilt auch ohne die Umsätze als Kleinunternehmer als gleich, wenn die Anmeldung ohne `smallBusinessRule`
 * gerechnet ist (vor #1811, ob mit oder ohne sie, ist unbekannt): So hat Haben sie vor #1268 gemeldet. Bei später
 * gerechneten fällt jede Änderung auf.
 * Kz 50 (#1267) fehlt im Vergleich: Sie wiederholt nur, was Kz 81, 86 und 87 schon mindern, ändert keine Steuer, und
 * vor #1267 gesendete Anmeldungen haben sie nicht. Kz 64 (§ 15a, #3144) rechnet Haben nicht: berechnet ist sie immer 0,
 * eine leere Kz 64 an Anmeldungen von vorher zählt wie 0, ebenso eine leere Kz 87 (0 % nach § 12 Abs. 3 UStG) an
 * Anmeldungen von vor #3407. Die beim Vermerk angenommene Rundung der Bemessungsgrundlagen (#2646) zählt nicht: Kz 83
 * einer vermerkten Anmeldung wird ohne sie verglichen und mit ihr gemeldet. Über ERiC gesendete haben keine; weicht dort
 * Kz 83 von den Kennzahlen ab, hat sich die Rechnung geändert, und das soll auffallen.
 */

/** Die gespeicherten Kennzahlen einer Anmeldung, wie computedValues sie liefert */
const FELDER = [
  "kz81",
  "kz86",
  "kz87",
  "kz21",
  "kz45",
  "kz60",
  "kz48",
  "kz66",
  "kz46",
  "kz47",
  "kz84",
  "kz85",
  "kz67",
  "kz41",
  "kz43",
  "kz89",
  "kz93",
  "kz61",
  "kz62",
  "kz39",
  "kz64",
  "kz83",
] as const;

export interface GesendetAbweichung {
  period: VatPeriod;
  /** z. B. „Kz 81“ */
  feld: string;
  gesendet: Cents;
  journal: Cents;
}

/** Abweichungen der zuletzt gesendeten Anmeldungen der Jahre `years` von der Rechnung aus dem Journal; `nur`: allein die eines Zeitraums */
export async function gesendeteAbweichungen(years: readonly number[], q: Db | Tx = db, nur?: VatPeriod): Promise<GesendetAbweichung[]> {
  if (years.length === 0) return [];
  const r = schema.vatReturns;
  const sent = await q
    .select()
    .from(r)
    .where(and(inArray(r.year, [...years]), eq(r.status, "sent"), nur && eq(r.month, nur.month)))
    .orderBy(r.year, r.month, desc(r.sentAt));
  const latest = new Map<string, (typeof sent)[number]>();
  for (const row of sent) if (!latest.has(`${row.year}-${row.month}`)) latest.set(`${row.year}-${row.month}`, row);
  const vermerkt = await vermerkteAnmeldungen([...latest.values()], q);
  const result: GesendetAbweichung[] = [];
  for (const row of latest.values()) {
    const period = { year: row.year, month: row.month };
    const { werte: heute, kz48OhneKleinunternehmer } = await berechnet(period, q);
    const gespeichert: Partial<Record<(typeof FELDER)[number], number | null>> = row.source === "manuell" ? (row.computed ?? {}) : row;
    const rundung = vermerkt.has(row.id) && row.source === "berechnet" ? kz83Rundung(row) : 0;
    for (const feld of FELDER) {
      const gesendet = gespeichert[feld] ?? 0;
      if (feld === "kz48" && row.smallBusinessRule === null && gesendet === kz48OhneKleinunternehmer) continue;
      const verglichen = feld === "kz83" ? gesendet - rundung : gesendet;
      if (verglichen !== heute[feld]) result.push({ period, feld: `Kz ${feld.slice(2)}`, gesendet, journal: heute[feld] });
    }
  }
  return result;
}

/** Welche der Anmeldungen außerhalb von Haben abgegeben und vermerkt sind */
async function vermerkteAnmeldungen(anmeldungen: readonly { id: string }[], q: Db | Tx): Promise<Set<string>> {
  if (anmeldungen.length === 0) return new Set();
  const f = schema.vatReturnFilings;
  const ids = anmeldungen.map((a) => a.id);
  const rows = await q.select({ id: f.vatReturnId }).from(f).where(inArray(f.vatReturnId, ids));
  return new Set(rows.map((row) => row.id));
}

/** Kurztext einer Abweichung, z. B. für den Befund der Prüfung beim Update */
export function gesendetText(a: GesendetAbweichung): string {
  return `Voranmeldung ${periodLabel(a.period)}, ${a.feld}: gesendet ${formatEuro(a.gesendet)}, aus dem Journal ${formatEuro(a.journal)}`;
}
