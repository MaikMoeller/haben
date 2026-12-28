import {
  ACCOUNTS,
  type Bargruendung,
  bargruendungAus,
  bargruendungFehler,
  bargruendungLines,
  type Cents,
  isKapitalgesellschaft,
  KAPITAL_KONTEN,
  type ManualLine,
  manualPosting,
} from "@haben/core";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { lockOpenings } from "./eroeffnung.ts";
import { openBooks, post } from "./ledger.ts";

/*
 * Bargründung einer GmbH oder UG (#4172): eine manuelle Buchung zum Gründungstag, keine Eröffnung. Eine Eröffnung zählte
 * in der E-Bilanz als Eigenkapital am Ende eines Vorjahres, das es nicht gibt (betriebsvermoegen in ebilanz.ts). Beträge
 * und Ausweis stehen in @haben/core (gruendung.ts).
 */

const e = schema.journalEntries;
const l = schema.journalLines;
const reversal = alias(schema.journalEntries, "reversal");

/** Hat das Journal eine Buchung, auch eine stornierte? Dann fragt die Einrichtung nicht nach dem Stammkapital */
export async function hatBuchungen(q: Db | Tx = db): Promise<boolean> {
  const [row] = await q.select({ id: e.id }).from(e).limit(1);
  return row !== undefined;
}

/** Bucht das Stammkapital als erste Buchung der Gesellschaft; der Aufrufer hat die Rückfrage gestellt und die Firma gespeichert */
export async function bucheBargruendung(tx: Tx, { tag, ...angaben }: Bargruendung & { tag: string }, today: string): Promise<string> {
  await lockOpenings(tx);
  const books = await openBooks(tx);
  const { kontenrahmen, rechtsform } = books;
  if (rechtsform !== "gmbh" && rechtsform !== "ug") throw new UserError("Stammkapital gibt es nur in GmbH und UG.");
  if (tag > today) throw new UserError("Der Gründungstag liegt in der Zukunft.");
  if (await hatBuchungen(tx)) throw new UserError("Es gibt schon Buchungen. Buche das Stammkapital unter Buchungen mit „Buchung erfassen“.");
  const fehler = Object.values(bargruendungFehler(rechtsform, angaben));
  if (fehler.length > 0) throw new UserError(fehler.join(" "));
  return post(tx, books, {
    date: tag,
    description: "Stammkapital laut Gesellschaftsvertrag",
    sourceType: "manuell",
    sourceId: crypto.randomUUID(),
    lines: manualPosting(bargruendungLines(kontenrahmen, angaben)),
  });
}

/** Die Bargründung aus den Buchungen am Gründungsdatum der Firmendaten, ohne stornierte; auch von Hand erfasste, dann auch in mehreren Teilen. Sonst null */
export async function gebuchteBargruendung(q: Db | Tx = db): Promise<(Bargruendung & { tag: string }) | null> {
  const { rechtsform, kontenrahmen, foundedOn } = await loadCompany(q);
  if (!isKapitalgesellschaft(rechtsform) || !foundedOn) return null;
  const rows = await q
    .select({ entryId: e.id, account: l.account, debit: l.debit, credit: l.credit })
    .from(l)
    .innerJoin(e, eq(l.entryId, e.id))
    .leftJoin(reversal, eq(reversal.reversesId, e.id))
    .where(and(eq(e.sourceType, "manuell"), eq(e.date, foundedOn), isNull(e.reversesId), isNull(reversal.id)))
    .orderBy(asc(l.id));
  const buchungen = new Map<string, ManualLine[]>();
  for (const { entryId, ...line } of rows) buchungen.set(entryId, [...(buchungen.get(entryId) ?? []), line]);
  // Nur was das gezeichnete Kapital bucht; ist darunter etwas anderes als Bargründung, etwa eine Sacheinlage, wäre die Bilanz unvollständig
  const { gezeichnet } = KAPITAL_KONTEN[kontenrahmen];
  const kapital = [...buchungen.values()].filter((lines) => lines.some((line) => line.account === gezeichnet));
  const teile = kapital.map((lines) => bargruendungAus(kontenrahmen, lines)).filter((teil) => teil !== null);
  if (teile.length === 0 || teile.length < kapital.length) return null;
  return {
    stammkapital: teile.reduce((sum, teil) => sum + teil.stammkapital, 0),
    eingefordert: teile.reduce((sum, teil) => sum + teil.eingefordert, 0),
    tag: foundedOn,
  };
}

/**
 * Eingeforderte Einlage, die noch nicht eingezahlt ist: was manuelle Buchungen gegen die Kapitalkonten dem Gesellschafter
 * belastet haben, abzüglich der Einzahlungen über Bank, Kasse oder von Hand. Nicht der Saldo des Verrechnungskontos:
 * Ausgelegte Belege mindern ihn, aber nicht die Einlage (§ 19 Abs. 2 Satz 2 GmbHG,
 * https://www.gesetze-im-internet.de/gmbhg/__19.html), und eine spätere Entnahme öffnet sie nicht wieder.
 * Auch ein Darlehen des Gesellschafters über dieses Konto zählt als Einzahlung; dann fehlt nur der Vorschlag in der Bank.
 */
export async function offeneEinlage(q: Db | Tx = db): Promise<Cents> {
  const { rechtsform, kontenrahmen } = await loadCompany(q);
  if (!isKapitalgesellschaft(rechtsform)) return 0;
  const kapital = Object.values(KAPITAL_KONTEN[kontenrahmen]);
  const gegenKapital = sql`exists (select 1 from ${schema.journalLines} k where k.entry_id = ${e.id} and ${inArray(sql`k.account`, kapital)})`;
  const [row] = await q
    .select({
      gefordert: sql<string>`coalesce(sum(${l.debit}) filter (where ${gegenKapital}), 0)`,
      eingezahlt: sql<string>`coalesce(sum(${l.credit}) filter (where not ${gegenKapital}), 0)`,
    })
    .from(l)
    .innerJoin(e, eq(l.entryId, e.id))
    .leftJoin(reversal, eq(reversal.reversesId, e.id))
    .where(
      and(
        eq(l.account, ACCOUNTS[kontenrahmen].gesellschafter),
        inArray(e.sourceType, ["manuell", "allocation", "kasse"]),
        isNull(e.reversesId),
        isNull(reversal.id),
      ),
    );
  return Math.max(0, Number(row?.gefordert ?? 0) - Number(row?.eingezahlt ?? 0));
}
