import { auszugKandidatenZeitraum, inCents } from "@haben/core";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { removeFiles } from "../../datei-entfernen.ts";
import { withActor } from "../../db/actor.ts";
import { fileInUse, lockFileUse } from "../../db/file-in-use.ts";
import { schema, type Tx } from "../../db/index.ts";
import { MAX_DOCUMENT_SIZE } from "../../grenzen.ts";
import { sha256Of, sniff, storeFile } from "../../storage.ts";
import { today } from "../../today.ts";
import { BankError } from "./bank-error.ts";

/*
 * Kontoauszug als Datei mit seinen Umsätzen (#2546): als Entwurf anlegen, ändern oder löschen, festschreiben und
 * stornieren. Haben liest aus der Datei nichts; Zeitraum und Salden trägt die Person ein. Die Sperren stehen auch in der
 * Datenbank (0559); hier davor dieselben Prüfungen mit verständlicher Meldung.
 */

const betrag = inCents(z.number().int().min(-100_000_000_000).max(100_000_000_000)).nullable();

const angaben = {
  periodFrom: z.iso.date(),
  periodTo: z.iso.date(),
  number: z.string().trim().max(100, "Die Auszugsnummer hat höchstens 100 Zeichen.").default(""),
  openingBalance: betrag,
  closingBalance: betrag,
  transactionIds: z.array(z.uuid()).max(5000),
};

const zeitraumStimmt = (a: { periodFrom: string; periodTo: string }) => a.periodFrom <= a.periodTo;
const ZEITRAUM_FALSCH = { message: "Der Zeitraum endet vor seinem Beginn.", path: ["periodTo"] };

export const auszugAnlegenSchema = z.object({ bankAccountId: z.uuid(), ...angaben }).refine(zeitraumStimmt, ZEITRAUM_FALSCH);
export const auszugAendernSchema = z.object({ id: z.uuid(), ...angaben }).refine(zeitraumStimmt, ZEITRAUM_FALSCH);

export type AuszugAnlegenInput = z.input<typeof auszugAnlegenSchema>;
export type AuszugAendernInput = z.input<typeof auszugAendernSchema>;
export type AuszugDatei = { bytes: Uint8Array; filename: string };

const ERLAUBT = new Set(["pdf", "jpeg", "png"]);

function geprueft(file: AuszugDatei): { sha256: string; mimeType: string; filename: string } {
  if (file.bytes.byteLength === 0) throw new BankError(`${file.filename}: Die Datei ist leer.`);
  if (file.bytes.byteLength > MAX_DOCUMENT_SIZE) throw new BankError(`${file.filename}: größer als 20 MB.`);
  const typ = sniff(file.bytes);
  if (!typ || !ERLAUBT.has(typ.kind)) throw new BankError(`${file.filename}: Als Kontoauszug sind PDF, JPEG und PNG erlaubt.`);
  const name = (file.filename.split(/[\\/]/).pop() ?? "").replace(/\p{Cc}/gu, "").trim();
  return { sha256: sha256Of(file.bytes), mimeType: typ.mimeType, filename: name.slice(-200) || "Kontoauszug" };
}

/** Konto sperren, wie beim Ausschließen: beide reihen sich dahinter ein */
async function kontoSperren(tx: Tx, accountId: string) {
  const [konto] = await tx.select().from(schema.bankAccounts).where(eq(schema.bankAccounts.id, accountId)).for("update");
  if (!konto || konto.excludedAt) throw new BankError("Das Konto ist ausgeschlossen oder nicht mehr vorhanden.");
  return konto;
}

/**
 * Umsätze an den Entwurf hängen: nur vom Konto, im Zeitraum mit Spielraum und auf keinem anderen Auszug. In der
 * Reihenfolge der Kennungen, damit zwei gleichzeitige Vorgänge in den Triggern nicht aufeinander warten.
 */
async function umsaetzeZuordnen(
  tx: Tx,
  statement: { id: string; bankAccountId: string; periodFrom: string; periodTo: string },
  transactionIds: readonly string[],
) {
  const ids = [...new Set(transactionIds)].sort();
  if (ids.length === 0) return;
  const t = schema.bankTransactions;
  const gefunden = await tx
    .select({ id: t.id, bookingDate: t.bookingDate })
    .from(t)
    .where(and(inArray(t.id, ids), eq(t.bankAccountId, statement.bankAccountId)));
  if (gefunden.length !== ids.length) throw new BankError("Ein gewählter Umsatz gehört nicht zu diesem Konto.");
  const spielraum = auszugKandidatenZeitraum({ von: statement.periodFrom, bis: statement.periodTo });
  if (gefunden.some((u) => u.bookingDate < spielraum.von || u.bookingDate > spielraum.bis)) {
    throw new BankError("Ein gewählter Umsatz liegt zu weit vom Zeitraum des Auszugs entfernt.");
  }
  const v = schema.bankStatementTransactions;
  const c = schema.bankStatementCancellations;
  const [vergeben] = await tx
    .select({ id: v.id })
    .from(v)
    .where(
      and(
        inArray(v.transactionId, ids),
        sql`${v.statementId} <> ${statement.id}`,
        sql`not exists (select 1 from ${c} where ${c.statementId} = ${v.statementId})`,
      ),
    )
    .limit(1);
  if (vergeben) throw new BankError("Ein gewählter Umsatz steht schon auf einem anderen Kontoauszug. Lade die Seite neu.");
  await tx.insert(v).values(ids.map((transactionId) => ({ statementId: statement.id, transactionId })));
}

/** Datei ablegen und den Auszug als Entwurf anlegen; dieselbe Datei nur einmal, solange der Auszug nicht storniert ist */
export async function auszugAnlegen(actor: string, input: AuszugAnlegenInput, file: AuszugDatei): Promise<{ id: string }> {
  const { transactionIds, ...data } = auszugAnlegenSchema.parse(input);
  if (data.periodTo > today()) throw new BankError("Der Zeitraum endet in der Zukunft.");
  const datei = geprueft(file);
  return withActor(actor, async (tx) => {
    await kontoSperren(tx, data.bankAccountId);
    await lockFileUse(tx, datei.sha256);
    const s = schema.bankStatements;
    const c = schema.bankStatementCancellations;
    const [schonDa] = await tx
      .select({ periodFrom: s.periodFrom })
      .from(s)
      .where(and(eq(s.sha256, datei.sha256), sql`not exists (select 1 from ${c} where ${c.statementId} = ${s.id})`));
    if (schonDa) throw new BankError("Diese Datei ist schon als Kontoauszug hochgeladen.");
    await storeFile(file.bytes, tx);
    const [row] = await tx
      .insert(s)
      .values({ ...data, ...datei, createdBy: actor })
      .returning({ id: s.id, bankAccountId: s.bankAccountId, periodFrom: s.periodFrom, periodTo: s.periodTo });
    await umsaetzeZuordnen(tx, row!, transactionIds);
    return { id: row!.id };
  });
}

/** Entwurf sperren; ein festgeschriebener Auszug bleibt, wie er ist */
async function entwurfSperren(tx: Tx, id: string) {
  const s = schema.bankStatements;
  const [row] = await tx.select().from(s).where(eq(s.id, id)).for("update");
  if (!row) throw new BankError("Den Kontoauszug gibt es nicht mehr.");
  if (row.lockedAt) throw new BankError("Der Kontoauszug ist festgeschrieben. Er lässt sich nur noch stornieren.");
  return row;
}

export async function auszugAendern(actor: string, input: AuszugAendernInput): Promise<void> {
  const { id, transactionIds, ...data } = auszugAendernSchema.parse(input);
  if (data.periodTo > today()) throw new BankError("Der Zeitraum endet in der Zukunft.");
  await withActor(actor, async (tx) => {
    const statement = await entwurfSperren(tx, id);
    await kontoSperren(tx, statement.bankAccountId);
    await tx.update(schema.bankStatements).set(data).where(eq(schema.bankStatements.id, id));
    await tx.delete(schema.bankStatementTransactions).where(eq(schema.bankStatementTransactions.statementId, id));
    await umsaetzeZuordnen(tx, { ...statement, ...data }, transactionIds);
  });
}

/** Löscht einen Entwurf samt Datei, wenn sie sonst niemand nutzt */
export async function auszugLoeschen(actor: string, id: string): Promise<void> {
  const { sha256, shared } = await withActor(actor, async (tx) => {
    const statement = await entwurfSperren(tx, id);
    await tx.delete(schema.bankStatementTransactions).where(eq(schema.bankStatementTransactions.statementId, id));
    await tx.delete(schema.bankStatements).where(eq(schema.bankStatements.id, id));
    return { sha256: statement.sha256, shared: await fileInUse(tx, statement.sha256) };
  });
  if (!shared) await removeFiles([sha256]);
}

export async function auszugFestschreiben(actor: string, id: string): Promise<void> {
  await withActor(actor, async (tx) => {
    const statement = await entwurfSperren(tx, id);
    await kontoSperren(tx, statement.bankAccountId);
    await tx.update(schema.bankStatements).set({ lockedAt: sql`now()` }).where(eq(schema.bankStatements.id, id));
  });
}

/** Storno eines festgeschriebenen Auszugs als Gegenzeile: Er bleibt samt Datei, seine Umsätze sind wieder frei */
export async function auszugStornieren(actor: string, id: string): Promise<void> {
  await withActor(actor, async (tx) => {
    const s = schema.bankStatements;
    const [statement] = await tx.select({ lockedAt: s.lockedAt }).from(s).where(eq(s.id, id)).for("update");
    if (!statement) throw new BankError("Den Kontoauszug gibt es nicht mehr.");
    if (!statement.lockedAt) throw new BankError("Ein Entwurf wird nicht storniert, sondern gelöscht.");
    const added = await tx
      .insert(schema.bankStatementCancellations)
      .values({ statementId: id, createdBy: actor })
      .onConflictDoNothing()
      .returning({ id: schema.bankStatementCancellations.id });
    if (!added.length) throw new BankError("Der Kontoauszug ist schon storniert.");
  });
}
