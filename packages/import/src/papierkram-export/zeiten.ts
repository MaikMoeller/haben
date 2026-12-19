import { createHash } from "node:crypto";
import type { Cents } from "@haben/core";
import { parseGermanAmount } from "../text.ts";
import { type ImportedTimeResult, isRealDate, MAX_TIME_MINUTES } from "../zeiten.ts";
import type { PapierkramExportTimeRow } from "./types.ts";

/*
 * Zeiteinträge aus dem Papierkram-Jahres-ZIP (#2480 / #416-Kommentar). Die CSV hat keine Rechnungs-ID: schon
 * abgerechnete Zeiten sind nicht erkennbar und landen ggf. als offen. Dauer in hh:mm, Kennung als Hash der Zeile.
 */

/** hh:mm oder h:mm → Minuten; ungültig = null */
export function minutesOfHhMm(value: string): number | null {
  const match = /^(\d{1,3}):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function externalIdOf(row: PapierkramExportTimeRow): string {
  return createHash("sha256")
    .update([row.date, row.begin, row.end, row.customer, row.project, row.duration, row.billableDuration, row.comment].join("|"), "utf8")
    .digest("hex");
}

function descriptionOf(row: PapierkramExportTimeRow): string {
  const parts = [row.comment, row.task, row.service].map((p) => p.trim()).filter(Boolean);
  return parts[0]?.slice(0, 2000) ?? "";
}

function rateCents(value: string): Cents | undefined {
  if (!value.trim()) return undefined;
  const amount = parseGermanAmount(value);
  if (amount === null || amount < 0) return undefined;
  return amount;
}

/** Eine CSV-Zeile → ImportedTime; customerId bleibt der Kundenname für die spätere Kontaktzuordnung */
export function mapPapierkramTime(row: PapierkramExportTimeRow): ImportedTimeResult {
  const timeId = externalIdOf(row);
  const customerId = row.customer.trim() || null;
  const fail = (reason: string): ImportedTimeResult => ({ ok: false, timeId, customerId, reason });
  if (!isRealDate(row.date)) return fail("Kein Datum.");
  const minutes = minutesOfHhMm(row.duration);
  if (minutes === null) return fail(`Dauer „${row.duration}“ ist kein hh:mm.`);
  if (minutes < 1) return fail("Keine Dauer.");
  if (minutes > MAX_TIME_MINUTES) return fail(`Dauer ${minutes} Minuten, Haben nimmt höchstens 24 Stunden je Eintrag.`);
  const billableRaw = row.billableDuration.trim() ? minutesOfHhMm(row.billableDuration) : minutes;
  if (billableRaw === null) return fail(`Abrechenbare Dauer „${row.billableDuration}“ ist kein hh:mm.`);
  if (billableRaw > MAX_TIME_MINUTES) {
    return fail(`Abrechenbare Dauer ${billableRaw} Minuten, Haben nimmt höchstens 24 Stunden je Eintrag.`);
  }
  if (billableRaw < 0) return fail("Abrechenbare Dauer negativ.");
  const nonBillable = row.nonBillable || billableRaw === 0;
  const billableMinutes = nonBillable || billableRaw === minutes || billableRaw === 0 ? null : billableRaw;
  return {
    ok: true,
    time: {
      timeId,
      customerId,
      workedOn: row.date,
      minutes,
      billableMinutes,
      nonBillable,
      description: descriptionOf(row),
      project: row.project.slice(0, 200),
      hourlyRateCents: rateCents(row.hourlyRate),
    },
  };
}

/**
 * Wie `mapPapierkramTime`, aber Kennungen sind innerhalb der Datei eindeutig: Bei gleicher Kennung bekommt die
 * zweite (und jede weitere) Zeile eine laufende Nummer angehängt (#3231). `numbered` zählt diese Zeilen für den Hinweis
 * im Testlauf.
 */
export function mapPapierkramTimes(rows: readonly PapierkramExportTimeRow[]): { times: ImportedTimeResult[]; numbered: number } {
  const seen = new Map<string, number>();
  const times = rows.map((row) => {
    const base = externalIdOf(row);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    const mapped = mapPapierkramTime(row);
    if (count === 1) return mapped;
    const timeId = `${base}-${count}`;
    return mapped.ok ? { ...mapped, time: { ...mapped.time, timeId } } : { ...mapped, timeId };
  });
  return { times, numbered: rows.length - seen.size };
}
