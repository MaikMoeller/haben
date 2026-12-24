import { sql } from "drizzle-orm";
import { bankAccountArchivedSql } from "../../db/bank-open.ts";
import { db } from "../../db/index.ts";
import { csv, iso, money } from "./csv.ts";
import type { ArchiveFile } from "./export-zip.ts";
import { yearEnd, yearStart } from "./jahr.ts";

/*
 * Umsätze von Hand im Jahresarchiv (#1867): `bank/von-hand.csv` sagt zu jedem von Hand eingetragenen Umsatz des Jahres,
 * wer ihn wann eingetragen hat, wo er auf dem Kontoauszug steht (die letzte Fundstelle; frühere stehen im Audit-Log) und
 * welchen Eintrag ein Storno aufhebt. Die Angaben des Umsatzes selbst stehen in `bank/<IBAN>/umsaetze.csv`.
 */

export const VON_HAND_HEADER = [
  "Konto",
  "Buchungsdatum",
  "Betrag",
  "Gegenpartei",
  "Fundstelle",
  "Fundstelle eingetragen",
  "Storno von",
  "Eingetragen von",
  "Eingetragen",
  "Umsatz-ID",
];

type Zeile = {
  konto: string;
  buchungsdatum: string;
  betrag: number;
  gegenpartei: string;
  fundstelle: string | null;
  fundstelleAm: Date | null;
  stornoVon: string | null;
  von: string;
  am: Date;
  umsatzId: string;
};

/** `bank/von-hand.csv` eines Jahres nach Buchungstag und Eintrag; null ohne Umsatz von Hand */
export async function vonHandDatei(year: number): Promise<ArchiveFile | null> {
  const zeilen = await db.execute<Zeile>(sql`
    select coalesce(a.iban, a.name) as konto, t.booking_date::text as buchungsdatum, t.amount as betrag,
           t.counterparty_name as gegenpartei, f.reference as fundstelle, f.created_at as "fundstelleAm",
           o.transaction_id as "stornoVon", e.created_by as von, e.created_at as am, t.id as "umsatzId"
      from bank_manual_entries e
      join bank_transactions t on t.id = e.transaction_id
      join bank_accounts a on a.id = t.bank_account_id
      left join bank_manual_entries o on o.id = e.reverses_id
      left join lateral (select r.reference, r.created_at from bank_manual_entry_references r
                          where r.entry_id = e.id order by r.created_at desc limit 1) f on true
     where t.booking_date between ${yearStart(year)}::date and ${yearEnd(year)}::date and ${bankAccountArchivedSql("a.id")}
     order by t.booking_date, e.created_at, e.id`);
  if (zeilen.length === 0) return null;
  return {
    path: "bank/von-hand.csv",
    content: csv(
      VON_HAND_HEADER,
      zeilen.map((z) => [
        z.konto,
        z.buchungsdatum,
        money(Number(z.betrag)),
        z.gegenpartei,
        z.fundstelle,
        iso(z.fundstelleAm && new Date(z.fundstelleAm)),
        z.stornoVon,
        z.von,
        iso(new Date(z.am)),
        z.umsatzId,
      ]),
    ),
    compress: true,
  };
}
