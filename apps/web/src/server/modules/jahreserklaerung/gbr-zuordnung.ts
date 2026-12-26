import { privatSeite, type Cents, kalenderjahrZeitraum } from "@haben/core";
import { aliasedTable, and, asc, desc, eq, gte, inArray, isNull, lt, notExists, sql } from "drizzle-orm";
import { z } from "zod";
import { zugangName } from "../../zugang-name.ts";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { gbrPartnerDerBuchung, gbrPartnerNumberSchema, loadCompany } from "../stammdaten/index.ts";

/*
 * Nachträgliche Zuordnung (#2540): Einlagen und Entnahmen ohne Gesellschafter an der Buchung (Import, automatisch gebuchte
 * Dauerbelege, Altbestand) ordnet man einem Gesellschafter zu. Das Journal ist festgeschrieben und die Beteiligtennummer
 * Teil des Siegels; die Zuordnung steht darum daneben in gbr_assignments, nur anhängbar, mit wer, wann, vorher und nachher.
 * Es gilt die jüngste Version (gbrPartnerDerBuchung); ein Storno folgt der Zuordnung der aufgehobenen Buchung.
 */

export const gbrAssignmentSchema = z.object({ entryId: z.uuid("Buchung ungültig."), partnerNumber: gbrPartnerNumberSchema });

/**
 * Buchung, die man zuordnen darf: ohne Gesellschafter an der Buchung, kein Storno, mit Privatkonto. Auch eine stornierte:
 * Steht ihr Storno im Folgejahr, fehlt sie sonst im Kapitalkonto ihres Jahres; der Storno folgt ihr.
 */
async function zuordenbareBuchung(tx: Tx, entryId: string) {
  const e = schema.journalEntries;
  const [entry] = await tx.select({ reversesId: e.reversesId, partner: e.gbrPartnerNumber, kontenrahmen: e.kontenrahmen }).from(e).where(eq(e.id, entryId));
  if (!entry) throw new UserError("Buchung nicht gefunden.");
  if (entry.reversesId) throw new UserError("Ein Storno folgt der Zuordnung der aufgehobenen Buchung.");
  if (entry.partner !== null) throw new UserError("Der Gesellschafter steht schon an der Buchung. Storniere sie und buche sie neu.");
  const lines = await tx.select({ account: schema.journalLines.account }).from(schema.journalLines).where(eq(schema.journalLines.entryId, entryId));
  if (!lines.some((line) => privatSeite(entry.kontenrahmen, line.account) !== null)) throw new UserError("Zuordnen lassen sich nur Einlagen und Entnahmen.");
}

/** Ordnet eine Einlage oder Entnahme ohne Gesellschafter einem Gesellschafter zu oder ändert die Zuordnung (neue Version) */
export async function assignGbrPartner(actor: string, input: z.input<typeof gbrAssignmentSchema>): Promise<void> {
  const parsed = gbrAssignmentSchema.safeParse(input);
  if (!parsed.success) throw new UserError(parsed.error.issues[0]?.message ?? "Zuordnung ungültig.");
  const { entryId, partnerNumber } = parsed.data;
  const a = schema.gbrAssignments;
  await withActor(actor, async (tx) => {
    if ((await loadCompany(tx)).rechtsform !== "gbr") throw new UserError("Die Gesellschafterauswahl gilt für Einlagen und Entnahmen einer GbR.");
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('haben.gbr_assignments'), hashtext(${entryId}))`);
    await zuordenbareBuchung(tx, entryId);
    const [partner] = await tx.select({ id: schema.gbrPartners.id }).from(schema.gbrPartners).where(eq(schema.gbrPartners.id, partnerNumber));
    if (!partner) throw new UserError("Gesellschafter nicht gefunden.");
    const [bisher] = await tx
      .select({ version: a.version, partnerNumber: a.partnerNumber })
      .from(a)
      .where(eq(a.journalEntryId, entryId))
      .orderBy(desc(a.version))
      .limit(1);
    if (bisher?.partnerNumber === partnerNumber) throw new UserError("Die Buchung ist diesem Gesellschafter schon zugeordnet.");
    await tx.insert(a).values({
      journalEntryId: entryId,
      version: (bisher?.version ?? 0) + 1,
      partnerNumber,
      previousPartnerNumber: bisher?.partnerNumber ?? null,
      createdBy: actor,
    });
  });
}

/** Konten des Jahres, die Privatkonten sind (privatSeite), je Kontenrahmen */
async function privatkontenDesJahres(year: number) {
  const e = schema.journalEntries;
  const l = schema.journalLines;
  const konten = await db
    .selectDistinct({ kontenrahmen: e.kontenrahmen, account: l.account })
    .from(l)
    .innerJoin(e, eq(e.id, l.entryId))
    .where(and(gte(e.date, kalenderjahrZeitraum(year).von), lt(e.date, kalenderjahrZeitraum(year + 1).von)));
  return konten.filter((k) => privatSeite(k.kontenrahmen, k.account) !== null).map((k) => k.account);
}

/** Protokoll der Zuordnungen je Buchung, älteste zuerst, mit dem Namen dessen, der zugeordnet hat */
async function protokolle(entryIds: string[]) {
  const a = schema.gbrAssignments;
  const zeilen = await db
    .select({
      entryId: a.journalEntryId,
      version: a.version,
      partnerNumber: a.partnerNumber,
      previousPartnerNumber: a.previousPartnerNumber,
      createdBy: a.createdBy,
      createdByName: zugangName(a.createdBy),
      createdAt: a.createdAt,
    })
    .from(a)
    .leftJoin(schema.user, eq(schema.user.id, a.createdBy))
    .where(inArray(a.journalEntryId, entryIds))
    .orderBy(asc(a.version));
  const je = new Map<string, Omit<(typeof zeilen)[number], "entryId">[]>();
  for (const { entryId, ...zeile } of zeilen) je.set(entryId, [...(je.get(entryId) ?? []), zeile]);
  return je;
}

/**
 * Einlagen und Entnahmen des Jahres ohne Gesellschafter an der Buchung, mit heutiger Zuordnung und Protokoll. Storni fehlen,
 * sie folgen der aufgehobenen Buchung; ebenso eine Buchung, die im selben Jahr storniert ist, denn zusammen ergeben beide
 * dort null. Steht der Storno erst im Folgejahr, bleibt sie in der Liste ihres Jahres.
 */
export async function gbrOhneZuordnung(year: number) {
  const privatkonten = await privatkontenDesJahres(year);
  if (privatkonten.length === 0) return [];
  const e = schema.journalEntries;
  const l = schema.journalLines;
  const storno = aliasedTable(e, "storno");
  const zeilen = await db
    .select({ entryId: e.id, date: e.date, description: e.description, kontenrahmen: e.kontenrahmen, account: l.account, debit: l.debit, credit: l.credit })
    .from(e)
    .innerJoin(l, eq(l.entryId, e.id))
    .where(
      and(
        gte(e.date, kalenderjahrZeitraum(year).von),
        lt(e.date, kalenderjahrZeitraum(year + 1).von),
        isNull(e.gbrPartnerNumber),
        isNull(e.reversesId),
        inArray(l.account, privatkonten),
        notExists(
          db
            .select({ id: storno.id })
            .from(storno)
            .where(and(eq(storno.reversesId, e.id), gte(storno.date, kalenderjahrZeitraum(year).von), lt(storno.date, kalenderjahrZeitraum(year + 1).von))),
        ),
      ),
    )
    .orderBy(asc(e.date), asc(e.createdAt), asc(e.id));
  const buchungen = new Map<string, { entryId: string; date: string; description: string; einlagen: Cents; entnahmen: Cents }>();
  for (const z of zeilen) {
    const seite = privatSeite(z.kontenrahmen, z.account);
    if (!seite) continue;
    const b = buchungen.get(z.entryId) ?? { entryId: z.entryId, date: z.date, description: z.description, einlagen: 0, entnahmen: 0 };
    if (seite === "einlage") b.einlagen += z.credit - z.debit;
    else b.entnahmen += z.debit - z.credit;
    buchungen.set(z.entryId, b);
  }
  const verlauf = await protokolle([...buchungen.keys()]);
  return [...buchungen.values()].map((b) => {
    const protokoll = verlauf.get(b.entryId) ?? [];
    return { ...b, partnerNumber: protokoll.at(-1)?.partnerNumber ?? null, protokoll };
  });
}

/**
 * Jahre früherer Buchungen, deren Storno im Jahr ohne Gesellschafter auf einem Privatkonto steht. Ein Storno
 * folgt seiner Buchung; zugeordnet wird sie im Jahr, in dem sie steht, nicht dort, wo der Storno steht.
 */
export async function stornoJahreOhneZuordnung(year: number): Promise<number[]> {
  const privatkonten = await privatkontenDesJahres(year);
  if (privatkonten.length === 0) return [];
  const e = schema.journalEntries;
  const l = schema.journalLines;
  const original = aliasedTable(e, "original");
  // Dieselbe Nummer ist im anderen Kontenrahmen kein Privatkonto (1800: SKR03 Privatentnahme, SKR04 Bank), darum je Zeile prüfen
  // Kalenderjahr: die GbR stellt je Kalenderjahr fest (SQL)
  const zeilen = await db
    .selectDistinct({ jahr: sql<number>`extract(year from ${original.date})::int`, kontenrahmen: e.kontenrahmen, account: l.account })
    .from(e)
    .innerJoin(original, eq(original.id, e.reversesId))
    .innerJoin(l, eq(l.entryId, e.id))
    .where(
      and(
        gte(e.date, kalenderjahrZeitraum(year).von),
        lt(e.date, kalenderjahrZeitraum(year + 1).von),
        lt(original.date, kalenderjahrZeitraum(year).von),
        sql`${gbrPartnerDerBuchung()} is null`,
        inArray(l.account, privatkonten),
      ),
    );
  const jahre = new Set(zeilen.filter((z) => privatSeite(z.kontenrahmen, z.account) !== null).map((z) => Number(z.jahr)));
  return [...jahre].sort((a, b) => a - b);
}

export type GbrOhneZuordnung = Awaited<ReturnType<typeof gbrOhneZuordnung>>;
