import {
  ERTRAG_ELTERN,
  type ErtragEltern,
  ertragNummernText,
  EXPENSE_CATEGORIES,
  type Kontenrahmen,
  ownAccountNameProblem,
  type OwnAccountParent,
  ownAccountParentInfo,
  ownAccountParents,
  ownAccountProblem,
  type Rechtsform,
  ZINS_PRIVAT_ELTERN,
  zinsPrivatEltern,
  zinsPrivatNummernText,
  istZinsPrivatEltern,
} from "@haben/core";
import { and, asc, eq, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { vorlagegrundlageText } from "../../db/vorlagegrundlage.ts";
import { UserError } from "../../errors.ts";
import { loadCompany } from "../stammdaten/index.ts";

/**
 * Eigene Sachkonten (#270, #1281, #3593): ein Konto mit eigener Nummer und eigenem Namen, das für Steuer, EÜR und E-Bilanz wie seine
 * Elternkategorie zählt: eine Ausgabekategorie oder eines der eingebauten Ertrags-, Zins- und Privatkonten (ERTRAG_ELTERN,
 * ZINS_PRIVAT_ELTERN). Angelegt wird im Kontenrahmen der Firma. Nummer und Elternkategorie sind danach fest (Trigger, drizzle/0211);
 * archivierte Konten bleiben für bestehende Buchungen auflösbar.
 */

export class OwnAccountError extends UserError {}

export interface OwnAccount {
  id: string;
  kontenrahmen: Kontenrahmen;
  account: string;
  name: string;
  parentCategory: OwnAccountParent;
  archivedAt: Date | null;
}

export interface OwnAccountInput {
  account: string;
  name: string;
  parentCategory: OwnAccountParent;
}

const columns = {
  id: schema.ownAccounts.id,
  kontenrahmen: schema.ownAccounts.kontenrahmen,
  account: schema.ownAccounts.account,
  name: schema.ownAccounts.name,
  parentCategory: schema.ownAccounts.parentCategory,
  archivedAt: schema.ownAccounts.archivedAt,
};

/** Ein eigenes Konto aufgelöst: ID für den Vorschlagsweg, Nummer, Elternkategorie und Name für Anzeige und Buchung */
export async function loadOwnAccount(q: Db | Tx, id: string): Promise<OwnAccount | null> {
  const [konto] = await q.select(columns).from(schema.ownAccounts).where(eq(schema.ownAccounts.id, id));
  return (konto as OwnAccount | undefined) ?? null;
}

/** Alle eigenen Konten, die aktiven zuerst, dann nach Nummer */
export async function listOwnAccounts(): Promise<OwnAccount[]> {
  const rows = await db
    .select(columns)
    .from(schema.ownAccounts)
    .orderBy(sql`${schema.ownAccounts.archivedAt} is not null`, asc(schema.ownAccounts.kontenrahmen), asc(schema.ownAccounts.account));
  return rows as OwnAccount[];
}

/** Nummer → Elternkategorie für den Kontenrahmen, auch archivierte: Buchungen darauf bleiben auswertbar */
export async function loadOwnAccountParents(kontenrahmen: Kontenrahmen, q: Db | Tx = db): Promise<Map<string, OwnAccountParent>> {
  const rows = await q
    .select({ account: schema.ownAccounts.account, parentCategory: schema.ownAccounts.parentCategory })
    .from(schema.ownAccounts)
    .where(eq(schema.ownAccounts.kontenrahmen, kontenrahmen));
  return new Map(rows.map((r) => [r.account, r.parentCategory as OwnAccountParent]));
}

/**
 * Namen der eigenen Konten für die synchronen Kontonamen (accountName): Schlüssel Kontenrahmen und Nummer. Die Auswertungen laden
 * sie vor dem Rechnen neu (refreshOwnAccountNames), Anlegen und Umbenennen auch.
 */
const names = new Map<string, string>();

export const ownAccountName = (kontenrahmen: Kontenrahmen, account: string): string | undefined => names.get(`${kontenrahmen}:${account}`);

/** Alle bekannten eigenen Konten des Kontenrahmens: Nummer → Name */
export const ownAccountNames = (kontenrahmen: Kontenrahmen): Record<string, string> =>
  Object.fromEntries([...names].filter(([key]) => key.startsWith(`${kontenrahmen}:`)).map(([key, name]) => [key.slice(6), name]));

export async function refreshOwnAccountNames(q: Db | Tx = db): Promise<void> {
  const rows = await q
    .select({ kontenrahmen: schema.ownAccounts.kontenrahmen, account: schema.ownAccounts.account, name: schema.ownAccounts.name })
    .from(schema.ownAccounts);
  names.clear();
  for (const r of rows) names.set(`${r.kontenrahmen}:${r.account}`, r.name);
}

/** Ob das Journal die Nummer schon kennt */
async function imJournalGebucht(q: Db | Tx, kontenrahmen: Kontenrahmen, account: string): Promise<boolean> {
  const [gebucht] = await q
    .select({ id: schema.journalLines.id })
    .from(schema.journalLines)
    .innerJoin(schema.journalEntries, eq(schema.journalEntries.id, schema.journalLines.entryId))
    .where(and(eq(schema.journalLines.account, account), eq(schema.journalEntries.kontenrahmen, kontenrahmen)))
    .limit(1);
  return gebucht !== undefined;
}

/** Privatkonten nur, wo die Rechtsform sie hat; eine Einstellungsdatei bringt ihre Rechtsform selbst mit und wird nicht geprüft */
function rechtsformProblem(parent: OwnAccountParent, rechtsform: Rechtsform): string | null {
  if (!istZinsPrivatEltern(parent) || zinsPrivatEltern(rechtsform).includes(parent)) return null;
  return "Eigene Privatkonten gibt es nur im Einzelunternehmen.";
}

export async function createOwnAccount(actor: string, input: OwnAccountInput): Promise<string> {
  const company = await loadCompany();
  const kontenrahmen = company.kontenrahmen;
  const name = input.name.trim();
  const problem =
    ownAccountProblem({ kontenrahmen, account: input.account, name, parentCategory: input.parentCategory }) ??
    rechtsformProblem(input.parentCategory, company.rechtsform);
  if (problem) throw new OwnAccountError(problem);
  const id = await withActor(actor, async (tx) => {
    // Gleichzeitiges Anlegen derselben Nummer: der Zweite wartet und sieht das Konto, statt am Unique-Index zu scheitern
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`own_accounts:${kontenrahmen}:${input.account}`}))`);
    const [vorhanden] = await tx
      .select({ id: schema.ownAccounts.id })
      .from(schema.ownAccounts)
      .where(and(eq(schema.ownAccounts.kontenrahmen, kontenrahmen), eq(schema.ownAccounts.account, input.account)));
    if (vorhanden) throw new OwnAccountError(`Das Konto ${input.account} gibt es schon.`);
    // Eine Nummer, die das Journal schon kennt, bedeutete für alte Buchungen plötzlich etwas anderes
    if (await imJournalGebucht(tx, kontenrahmen, input.account))
      throw new OwnAccountError(`Auf ${input.account} ist im Journal schon gebucht; bitte eine freie Nummer nehmen.`);
    const [created] = await tx
      .insert(schema.ownAccounts)
      .values({ kontenrahmen, account: input.account, name, parentCategory: input.parentCategory, createdBy: actor })
      .returning({ id: schema.ownAccounts.id });
    return created!.id;
  });
  await refreshOwnAccountNames();
  return id;
}

/**
 * Eigenes Konto aus der Einstellungsdatei einer anderen Instanz (#488) in der Transaktion des Aufrufers, auch archiviert.
 * Die Instanz hat noch keine Buchung (modules/instanzwechsel); der Aufrufer frischt danach refreshOwnAccountNames auf.
 */
export async function insertImportedOwnAccount(
  tx: Tx,
  actor: string,
  input: OwnAccountInput & { kontenrahmen: Kontenrahmen; archived: boolean },
): Promise<void> {
  const { kontenrahmen, account, parentCategory } = input;
  const name = input.name.trim();
  const problem = ownAccountProblem({ kontenrahmen, account, name, parentCategory });
  if (problem) throw new OwnAccountError(problem);
  const [vorhanden] = await tx
    .select({ id: schema.ownAccounts.id })
    .from(schema.ownAccounts)
    .where(and(eq(schema.ownAccounts.kontenrahmen, kontenrahmen), eq(schema.ownAccounts.account, account)));
  if (vorhanden) throw new OwnAccountError(`Das Konto ${account} gibt es schon.`);
  await tx.insert(schema.ownAccounts).values({ kontenrahmen, account, name, parentCategory, createdBy: actor, archivedAt: input.archived ? new Date() : null });
}

export async function renameOwnAccount(actor: string, id: string, name: string): Promise<void> {
  const clean = name.trim();
  const problem = ownAccountNameProblem(clean);
  if (problem) throw new OwnAccountError(problem);
  await withActor(actor, async (tx) => {
    const [konto] = await tx.select({ id: schema.ownAccounts.id }).from(schema.ownAccounts).where(eq(schema.ownAccounts.id, id)).for("update");
    if (!konto) throw new OwnAccountError("Konto nicht gefunden.");
    await tx.update(schema.ownAccounts).set({ name: clean, updatedAt: sql`now()` }).where(eq(schema.ownAccounts.id, id));
  });
  await refreshOwnAccountNames();
}

/** Archivieren oder wieder aktivieren; ein archiviertes Konto steht nicht mehr zur Auswahl, bestehende Buchungen behalten es */
export async function setOwnAccountArchived(actor: string, id: string, archived: boolean): Promise<void> {
  await withActor(actor, async (tx) => {
    const [konto] = await tx.select().from(schema.ownAccounts).where(eq(schema.ownAccounts.id, id)).for("update");
    if (!konto) throw new OwnAccountError("Konto nicht gefunden.");
    if (archived === (konto.archivedAt !== null)) return;
    await tx
      .update(schema.ownAccounts)
      .set({ archivedAt: archived ? sql`now()` : null, updatedAt: sql`now()` })
      .where(eq(schema.ownAccounts.id, id));
  });
}

/** Nummer je ID aller eigenen Konten, auch archivierter: Belege und Zeilen zeigen über die ID darauf */
export async function loadOwnAccountNumbers(q: Db | Tx = db): Promise<Map<string, string>> {
  const rows = await q.select({ id: schema.ownAccounts.id, account: schema.ownAccounts.account }).from(schema.ownAccounts);
  return new Map(rows.map((r) => [r.id, r.account]));
}

/**
 * Warum ein eigenes Konto an einem Beleg oder an einer Zeile der Aufteilung mit dieser Kategorie nicht gewählt werden darf;
 * null, wenn es geht. Es muss zum Kontenrahmen der Firma gehören und die Kategorie als Elternkategorie haben; ein archiviertes
 * nehmen nur Belege, die es schon haben (`current`).
 */
export async function ownAccountAssignmentProblem(
  q: Db | Tx,
  ownAccountId: string | null,
  category: string | null,
  current: string | null = null,
): Promise<string | null> {
  if (ownAccountId === null) return null;
  const [konto] = await q.select().from(schema.ownAccounts).where(eq(schema.ownAccounts.id, ownAccountId));
  if (!konto) return "Konto nicht gefunden.";
  if (category === null) return "Ein eigenes Konto braucht eine Kategorie.";
  if ((await loadCompany(q)).kontenrahmen !== konto.kontenrahmen) return "Das eigene Konto gehört zu einem anderen Kontenrahmen als dem der Firma.";
  if (konto.parentCategory !== category) return "Die Elternkategorie des eigenen Kontos passt nicht zur Kategorie.";
  if (konto.archivedAt !== null && ownAccountId !== current) return "Das eigene Konto ist archiviert.";
  return null;
}

/** Eigenes Konto und Kategorie einer Position eines Belegs */
export interface OwnAccountUse {
  ownAccountId: string | null;
  category: string | null;
}

/**
 * Probleme der eigenen Konten in den Positionen eines Belegs (ownAccountAssignmentProblem), in ihrer Reihenfolge. Ein
 * archiviertes Konto nimmt eine Position nur, wenn eine der `bisher` gespeicherten Positionen es hatte; beim Buchen ist
 * das der gespeicherte Stand.
 */
export async function documentOwnAccountProblems(q: Db | Tx, zeilen: readonly OwnAccountUse[], bisher: readonly (string | null)[]): Promise<string[]> {
  const bisherZeilen = new Set(bisher);
  const problems: string[] = [];
  for (const { ownAccountId, category } of zeilen) {
    const current = ownAccountId !== null && bisherZeilen.has(ownAccountId) ? ownAccountId : null;
    const problem = await ownAccountAssignmentProblem(q, ownAccountId, category, current);
    if (problem) problems.push(problem);
  }
  return problems;
}

/** Löscht ein Konto, auf das noch nichts zeigt (nach einem Vertippen) */
export async function deleteOwnAccount(actor: string, id: string): Promise<void> {
  await withActor(actor, async (tx) => {
    const [konto] = await tx.select().from(schema.ownAccounts).where(eq(schema.ownAccounts.id, id)).for("update");
    if (!konto) throw new OwnAccountError("Konto nicht gefunden.");
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`own_accounts:${konto.kontenrahmen}:${konto.account}`}))`);
    const [beleg] = await tx.select({ id: schema.documents.id }).from(schema.documents).where(eq(schema.documents.ownAccountId, id)).limit(1);
    // Positionen einer Vorlagegrundlage sind ausgeblendet (#3298): Sie blockieren das Löschen weiter (die Zeilen bleiben
    // gespeichert), aber die Meldung nennt den Grund, statt von sichtbaren Belegen zu sprechen
    const [zeile] = await tx
      .select({
        id: schema.documentSplits.id,
        vorlage: sql<boolean>`exists (select 1 from documents v where v.id = ${schema.documentSplits.documentId} and ${sql.raw(vorlagegrundlageText("v"))})`,
      })
      .from(schema.documentSplits)
      .where(eq(schema.documentSplits.ownAccountId, id))
      .limit(1);
    if (beleg || (zeile && !zeile.vorlage)) throw new OwnAccountError(`Das Konto ${konto.account} wird in Belegen verwendet; es lässt sich nur archivieren.`);
    if (zeile?.vorlage) {
      throw new OwnAccountError(`Das Konto ${konto.account} wird in einer Vorlagegrundlage verwendet; es lässt sich nur archivieren.`);
    }
    // Eine Vorlage nennt das Konto je Position in `amounts` (#3673), auch eine pausierte oder beendete
    const r = schema.recurringDocuments;
    const [vorlage] = await tx
      .select({ name: r.name })
      .from(r)
      .where(sql`${r.amounts} @> ${JSON.stringify([{ ownAccountId: id }])}::jsonb`)
      .orderBy(asc(r.name))
      .limit(1);
    if (vorlage) throw new OwnAccountError(`Das Konto ${konto.account} steht im Dauerbeleg „${vorlage.name}“; es lässt sich nur archivieren.`);
    // Eine Zuordnung im Bankabgleich (#270) steht auch dann noch auf dem Konto, wenn ihre Journalzeile aufgehoben ist
    const [zuordnung] = await tx.select({ id: schema.allocations.id }).from(schema.allocations).where(eq(schema.allocations.ownAccountId, id)).limit(1);
    if (zuordnung) {
      throw new OwnAccountError(`Das Konto ${konto.account} ist einem Bankumsatz zugeordnet; es lässt sich nur archivieren.`);
    }
    const [position] = await tx.select({ id: schema.invoiceLines.id }).from(schema.invoiceLines).where(eq(schema.invoiceLines.ownAccountId, id)).limit(1);
    if (position) throw new OwnAccountError(`Das Konto ${konto.account} steht an einer Rechnungsposition; es lässt sich nur archivieren.`);
    const [darlehen] = await tx
      .select({ name: schema.loans.name })
      .from(schema.loans)
      .where(eq(schema.loans.interestOwnAccountId, id))
      .orderBy(asc(schema.loans.name))
      .limit(1);
    if (darlehen) throw new OwnAccountError(`Das Konto ${konto.account} ist Zinskonto des Darlehens „${darlehen.name}“; es lässt sich nur archivieren.`);
    if (await imJournalGebucht(tx, konto.kontenrahmen, konto.account)) {
      throw new OwnAccountError(`Auf ${konto.account} ist im Journal schon gebucht; das Konto lässt sich nur archivieren.`);
    }
    await tx.delete(schema.ownAccounts).where(eq(schema.ownAccounts.id, id));
  });
  await refreshOwnAccountNames();
}

/** Überschriften der Auswahl „Elternkategorie“ */
export type OwnAccountGruppe = "ausgaben" | "ertraege" | "zinsPrivat";

/** Die eigenen Konten des Kontenrahmens der Firma mit den Elternkategorien, die für ein neues Konto zur Wahl stehen (Einstellungen, Beleg) */
export async function ownAccountsOverview() {
  const company = await loadCompany();
  const accounts = (await listOwnAccounts())
    .filter((a) => a.kontenrahmen === company.kontenrahmen)
    .map((a) => ({
      id: a.id,
      account: a.account,
      name: a.name,
      parentCategory: a.parentCategory,
      parentLabel: ownAccountParentInfo(a.parentCategory)?.label ?? a.parentCategory,
      archived: a.archivedAt !== null,
    }));
  const { kontenrahmen, rechtsform } = company;
  const parents: { value: OwnAccountParent; label: string; gruppe: OwnAccountGruppe; nummern: string }[] = [
    ...ownAccountParents(kontenrahmen).map((value) => ({
      value,
      label: EXPENSE_CATEGORIES[value].label,
      gruppe: "ausgaben" as const,
      nummern: `Die Nummer liegt im Bereich von ${EXPENSE_CATEGORIES[value][kontenrahmen]}.`,
    })),
    ...(Object.keys(ERTRAG_ELTERN) as ErtragEltern[]).map((value) => ({
      value,
      label: ERTRAG_ELTERN[value].label,
      gruppe: "ertraege" as const,
      nummern: `Es passen ${ertragNummernText(kontenrahmen, value)}.`,
    })),
    ...zinsPrivatEltern(rechtsform).map((value) => ({
      value,
      label: ZINS_PRIVAT_ELTERN[value].label,
      gruppe: "zinsPrivat" as const,
      nummern: `Es passen ${zinsPrivatNummernText(kontenrahmen, value)}.`,
    })),
  ];
  return { kontenrahmen, accounts, parents };
}
