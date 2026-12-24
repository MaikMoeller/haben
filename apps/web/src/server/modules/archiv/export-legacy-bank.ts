import { SEV_UMSATZ_STATUS } from "@haben/import";
import { and, asc, between, sql } from "drizzle-orm";
import { LEGACY_SOURCE } from "../../../lib/altbestand.ts";
import { bankAccountArchivedSql } from "../../db/bank-open.ts";
import { db, schema } from "../../db/index.ts";
import { csv, money } from "./csv.ts";
import type { ArchiveFile } from "./export-zip.ts";
import { yearEnd, yearStart } from "./jahr.ts";

const l = schema.legacyBankTransactions;

/**
 * Ein Umsatz der bisherigen Buchhaltung an einem Tag, den Haben für dasselbe Konto selbst führt: Er steht unter bank/ aus
 * Haben und kommt nicht ein zweites Mal ins Archiv (#472). Haben führt einen Tag, wenn ihn der Zeitraum eines Kontoauszugs
 * oder Abrufs abdeckt; ein einzelner Umsatz reicht nicht, denn dann fehlten die übrigen des Tages in beiden Teilen. Im
 * Zweifel bleibt die Zeile drin: Ein fehlender Umsatz wiegt schwerer als ein doppelter. Verglichen wird nach Buchungstag
 * und tageweise, nicht Umsatz für Umsatz, weil Banken den Verwendungszweck je Weg anders schreiben (docs/bank.md).
 *
 * Den letzten Tag eines Imports führt Haben nur, wenn der Import nach diesem Tag lief; ein Abruf am Mittag kennt die
 * Umsätze des Nachmittags nicht. Importe nach Beginn des Exports zählen nicht: Der Haben-Teil bank/ ist dann schon
 * gelesen, sonst fehlte ein Umsatz in beiden Teilen. Den Beginn misst die Uhr der Datenbank wie `created_at`; die des
 * App-Servers kann abweichen.
 *
 * Das Konto erkennt Haben an der IBAN. PayPal hat keine; dort gilt das PayPal-Konto nur, wenn es auf beiden Seiten genau
 * eines gibt.
 */
export const inHabenGefuehrt = (importsUntil?: Date) => sql<boolean>`exists (
  select 1 from bank_accounts a
  join bank_imports i on i.bank_account_id = a.id
    and i.created_at <= ${importsUntil ? sql`${importsUntil.toISOString()}::timestamptz` : sql`clock_timestamp()`}
    and ${l.date} >= i.period_from
    and (${l.date} < i.period_to
      or (${l.date} = i.period_to and i.created_at >= (i.period_to + 1)::timestamp at time zone 'Europe/Berlin'))
  where ${bankAccountArchivedSql("a.id")}
    and ((${l.accountIban} is not null and a.iban = ${l.accountIban})
      or (${l.accountKind} = 'paypal' and a.provider = 'paypal'
        and (select count(*) from bank_accounts p where p.provider = 'paypal' and ${bankAccountArchivedSql("p.id")}) = 1
        and (select count(distinct o.account_id) from legacy_bank_transactions o where o.source = ${l.source} and o.account_kind = 'paypal') = 1)))`;

/** Bankumsätze der bisherigen Buchhaltung im Jahr, ohne die Tage, die Haben selbst führt (`lexoffice/bankumsaetze.csv` wie die übrigen Dateien des Altbestands) */
export async function legacyBankFile(year: number, importsUntil?: Date): Promise<ArchiveFile | null> {
  const rows = await db
    .select({
      date: l.date,
      valueDate: l.valueDate,
      accountName: l.accountName,
      accountIban: l.accountIban,
      amount: l.amount,
      fee: l.fee,
      currency: l.currency,
      counterpartyName: l.counterpartyName,
      counterpartyIban: l.counterpartyIban,
      purpose: l.purpose,
      status: l.status,
      transferId: l.transferId,
      externalId: l.externalId,
      accountId: l.accountId,
      source: l.source,
      createdAt: l.createdAt,
    })
    .from(l)
    .where(and(between(l.date, yearStart(year), yearEnd(year)), sql`not ${inHabenGefuehrt(importsUntil)}`))
    .orderBy(asc(l.accountId), asc(l.date), asc(l.externalId));
  if (rows.length === 0) return null;
  return {
    path: "lexoffice/bankumsaetze.csv",
    content: csv(
      [
        "Buchungstag",
        "Wertstellung",
        "Konto",
        "IBAN",
        "Betrag",
        "Gebühr",
        "Währung",
        "Gegenseite",
        "Gegen-IBAN",
        "Verwendungszweck",
        "Status",
        "Umbuchung mit Umsatz-ID",
        "Umsatz-ID",
        "Konto-ID",
        "Quelle",
        "Abgerufen am",
      ],
      rows.map((r) => [
        r.date,
        r.valueDate ?? "",
        r.accountName ?? "",
        r.accountIban ?? "",
        money(r.amount),
        r.fee === null ? "" : money(r.fee),
        r.currency,
        r.counterpartyName ?? "",
        r.counterpartyIban ?? "",
        r.purpose ?? "",
        SEV_UMSATZ_STATUS[r.status] ?? r.status,
        r.transferId ?? "",
        r.externalId,
        r.accountId,
        LEGACY_SOURCE[r.source].name,
        r.createdAt.toISOString(),
      ]),
    ),
    compress: true,
  };
}
