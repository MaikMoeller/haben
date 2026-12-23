import { kalenderjahr, kalenderjahrZeitraum, wirtschaftsjahrZu } from "@haben/core";
import { sql } from "drizzle-orm";
import { bankAccountArchivedSql } from "../../db/bank-open.ts";
import { db } from "../../db/index.ts";
import { today } from "../../today.ts";
import { loadCompany, wirtschaftsjahrEinstellung } from "../stammdaten/index.ts";
import { exportYears } from "./export.ts";
import { assetsOfYear, vehiclesOfYear } from "./export-bookings.ts";

/** Diese Jahre schreibt der Vollexport von selbst, wie der Download (routes/api/export/$jahr.ts) */
export const ERSTES_JAHR = 2000;
export const LETZTES_JAHR = 2100;

/** Kalenderjahre von `von` bis `bis`, beide eingeschlossen */
const jahreVonBis = (von: number, bis: number): number[] => Array.from({ length: Math.max(0, bis - von + 1) }, (_, i) => von + i);

/**
 * Alle Jahre, in deren Archiv etwas steht: Wer danach die Instanz löscht, soll nichts verlieren. Zur Auswahl beim Download
 * (exportYears) kommt, was das Archiv nach einem eigenen Datum einordnet, das dort nicht zählt. vollexport-jahre.test.ts
 * vergleicht die Tabellen hier mit denen, die das Archiv liest.
 *
 * Ein einzelnes Datum ergibt sein Jahr, auch ein unsinniges; vollexport() nennt es dann, statt es zu schreiben. Ein Zeitraum
 * füllt nur die Jahre von ERSTES_JAHR bis heute: Eine Datei der Bank über 1000 bis 9999 ergäbe sonst 9000 Archive.
 */
export async function jahreMitDaten(now: Date): Promise<number[]> {
  const heute = today(now);
  const zeitraeume = await db.execute<{ von: string; bis: string }>(sql`
    select tag::text as von, tag::text as bis from (
      select issue_date as tag from quotes where status = 'final'
      union select date from legacy_dunnings
      union select date from legacy_voucher_payments
      union select date from pauschalen
      union select date from cash_entries
      union select date from write_offs
      union select date from document_settlements
      union select date from invoice_settlements
      union select (anfrage_zeitpunkt at time zone 'Europe/Berlin')::date from ustid_bestaetigungen
      union select (at at time zone 'Europe/Berlin')::date from audit_log
    ) tage
    -- Ein Kontoauszug steht in jedem Jahr seines Zeitraums mit derselben Zeile in bank/importe.csv, auch ohne Umsatz. Beide
    -- Grenzen rücken höchstens bis zum anderen Ende, so bleibt auch ein Auszug ganz vor 2000 oder in der Zukunft dabei
    union select greatest(period_from, least(period_to, ${kalenderjahrZeitraum(ERSTES_JAHR).von}::date))::text,
                 greatest(period_from, least(period_to, ${heute}::date))::text from bank_imports
      where period_from is not null and period_to is not null
        and ${bankAccountArchivedSql("bank_account_id")}`);
  const jahre = zeitraeume.flatMap(({ von, bis }) => jahreVonBis(kalenderjahr(von), kalenderjahr(bis)));
  return [...(await exportYears(now)), ...jahre, ...(await jahreMitAnlagen(heute))];
}

/**
 * Jahre mit Zeilen im Anlagenverzeichnis oder bei den geleasten Fahrzeugen, auch ohne gebuchte AfA: das erste jeder Anlage
 * und danach bis zum laufenden. Ob ein Jahr Zeilen hat, folgt aus dem Abschreibungsplan, deshalb fragt die Suche dieselben
 * Funktionen wie das Archiv. Anlagen zählen nach Wirtschaftsjahren, benannt nach dem Ende: Beginnt es im Juli, steht ein Kauf
 * vom August 2026 im Archiv 2027. Fahrzeuge und alles andere im Archiv zählen nach Kalenderjahren (jahr.ts).
 */
async function jahreMitAnlagen(heute: string): Promise<number[]> {
  const beginne = await db.execute<{ tag: string; anlage: boolean }>(sql`
    select coalesce(opening_date, acquisition_date)::text as tag, true as anlage from assets
    union select coalesce(opening_date, lease_start)::text, false from leased_vehicles`);
  if (beginne.length === 0) return [];
  const einstellung = wirtschaftsjahrEinstellung(await loadCompany());
  const jahrDes = (tag: string) => wirtschaftsjahrZu(tag, einstellung).jahr;
  const erste = beginne.map(({ tag, anlage }) => (anlage ? jahrDes(tag) : kalenderjahr(tag)));
  const jahre = [...erste];
  for (const jahr of jahreVonBis(Math.max(ERSTES_JAHR, Math.min(...erste)), jahrDes(heute))) {
    if ((await assetsOfYear(jahr)).length > 0 || (await vehiclesOfYear(jahr)).length > 0) jahre.push(jahr);
  }
  return jahre;
}
