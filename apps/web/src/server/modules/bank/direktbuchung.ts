import {
  ACCOUNTS,
  type Cents,
  directPosting,
  type DirectBooking,
  type Kontenrahmen,
  type PostingLine,
  type Rechtsform,
  zinsPrivatElternDerBuchung,
} from "@haben/core";
import { asc, inArray } from "drizzle-orm";
import { schema, type Tx } from "../../db/index.ts";
import { loadOwnAccount, ownAccountAssignmentProblem } from "../eigene-konten/index.ts";
import { BankError } from "./bank-error.ts";

/** Buchung ohne Beleg und ohne Kategorie; ein eigenes Zins- oder Privatkonto (#3593) steht statt des eingebauten Gegenkontos in der Zeile */
export async function direktbuchung(
  tx: Tx,
  { kontenrahmen, rechtsform }: { kontenrahmen: Kontenrahmen; rechtsform: Rechtsform },
  kind: DirectBooking,
  amount: Cents,
  ownAccountId: string | null | undefined,
): Promise<{ lines: PostingLine[]; target: { ownAccountId?: string } }> {
  const lines = directPosting(kind, amount, kontenrahmen, rechtsform);
  if (!ownAccountId) return { lines, target: {} };
  const eltern = zinsPrivatElternDerBuchung(kind, amount, rechtsform);
  if (!eltern) throw new BankError("Für diese Buchungsart gibt es kein eigenes Konto.");
  const problem = await ownAccountAssignmentProblem(tx, ownAccountId, eltern);
  if (problem) throw new BankError(problem);
  const { account } = (await loadOwnAccount(tx, ownAccountId))!;
  const bank = ACCOUNTS[kontenrahmen].bank;
  return { lines: lines.map((line) => (line.account === bank ? line : { ...line, account })), target: { ownAccountId } };
}

interface Teil {
  kind: string;
  kost1Id?: string | null;
  kost2Id?: string | null;
  ownAccountId?: string | null;
  kategorie?: { ownAccountId?: string | null };
}

/**
 * Sperrt Kostenstellen und eigene Konten aller Teile vor dem ersten Schreiben. Sonst hielte die Transaktion schon das
 * Änderungsprotokoll und wartete dann auf ein Konto, das gerade archiviert oder gelöscht wird und seinerseits auf das Protokoll wartet.
 */
export async function sperreKontierung(tx: Tx, teile: readonly Teil[]): Promise<void> {
  const { costCenters, ownAccounts } = schema;
  const vorhanden = (ids: (string | null | undefined)[]) => ids.filter((id): id is string => id != null);
  const stellen = vorhanden(teile.flatMap((teil) => [teil.kost1Id, teil.kost2Id]));
  if (stellen.length)
    await tx.select({ id: costCenters.id }).from(costCenters).where(inArray(costCenters.id, stellen)).orderBy(asc(costCenters.id)).for("share");
  const konten = vorhanden(teile.flatMap((teil) => [teil.ownAccountId, teil.kategorie?.ownAccountId]));
  if (konten.length) await tx.select({ id: ownAccounts.id }).from(ownAccounts).where(inArray(ownAccounts.id, konten)).orderBy(asc(ownAccounts.id)).for("share");
}
