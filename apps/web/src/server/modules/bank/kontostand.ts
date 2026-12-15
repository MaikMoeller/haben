import { addDays, type Cents } from "@haben/core";
import { and, eq, sql } from "drizzle-orm";
import { bankDuplicateConfirmedSql, echterImport } from "../../db/bank-open.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";

/** Lückenloser Kontoauszug bis zum Stichtag; ohne sichere Grundlage wird kein Saldo geschätzt. */
export async function kontoStandAm(bankAccountId: string, tag: string, q: Db | Tx = db): Promise<{ stand: Cents | null; grund: string | null }> {
  const i = schema.bankImports;
  const auszuege = await q
    .select({ von: i.periodFrom, bis: i.periodTo, anfang: i.openingBalance })
    .from(i)
    .where(and(eq(i.bankAccountId, bankAccountId), echterImport, sql`${i.periodFrom} is not null`))
    .orderBy(i.periodFrom, i.createdAt);
  const erster = auszuege[0];
  if (!erster?.von) return { stand: null, grund: "In Haben gibt es für das Konto noch keinen Kontoauszug oder Abruf mit Zeitraum." };
  if (erster.von > addDays(tag, 1)) return { stand: null, grund: `Haben führt das Konto erst ab ${formatDe(erster.von)}, nicht ab dem Tag nach dem Stichtag.` };
  if (erster.anfang === null) return { stand: null, grund: "Der erste Kontoauszug in Haben nennt keinen Anfangssaldo." };
  // let: Cursor durch den bisher lückenlos abgedeckten Auszugszeitraum.
  let bis = addDays(erster.von, -1);
  for (const a of auszuege) {
    if (bis >= tag) break;
    if (a.von! > addDays(bis, 1))
      return { stand: null, grund: `Den Kontoauszügen in Haben fehlt die Zeit vom ${formatDe(addDays(bis, 1))} bis ${formatDe(addDays(a.von!, -1))}.` };
    const ende = a.bis ?? a.von!;
    if (ende > bis) bis = ende;
  }
  if (bis < tag) return { stand: null, grund: `Die Kontoauszüge in Haben reichen nur bis ${formatDe(bis)}, nicht bis zum Stichtag.` };
  const t = schema.bankTransactions;
  const [row] = await q
    .select({ s: sql<string | null>`sum(${t.amount})` })
    .from(t)
    .where(
      and(eq(t.bankAccountId, bankAccountId), sql`${t.bookingDate} >= ${erster.von} and ${t.bookingDate} <= ${tag}`, sql`not ${bankDuplicateConfirmedSql}`),
    );
  return { stand: erster.anfang + Number(row?.s ?? 0), grund: null };
}

function formatDe(day: string): string {
  return `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;
}
