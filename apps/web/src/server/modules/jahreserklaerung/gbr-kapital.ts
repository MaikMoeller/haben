import { inCents, type Cents } from "@haben/core";
import { and, eq, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { gbrPartnerNumberSchema, jahrDesTages, listGbrPartners, loadCompany } from "../stammdaten/index.ts";
import { euerYear } from "./annual.ts";
import { gbrReport } from "./gbr.ts";
import { stornoJahreOhneZuordnung } from "./gbr-zuordnung.ts";

/*
 * Kapital- und Privatkonten je Gesellschafter (#2540). Gebucht wird auf die Privatkonten des Kontenrahmens, der Gesellschafter
 * steht an der Buchung oder in ihrer nachträglichen Zuordnung (gbrPartnerDerBuchung). Das Kapitalkonto ist in der EÜR eine Rechengröße, kein
 * Bestandsvergleich (§ 4 Abs. 3 EStG): Anfangsstand + Gewinnanteil + Einlagen − Entnahmen = Endstand, der Anfangsstand des
 * Folgejahres. Es zeigt, wer mehr oder weniger entnommen hat, als ihm zusteht.
 */

/** Höchstens 1 Mrd. € je Gesellschafter, wie die Prüfung in der Datenbank (gbr_capital_openings_amount) */
const centsSchema = inCents(z.number().int("Betrag in ganzen Cent.").min(-100_000_000_000, "Betrag zu klein.").max(100_000_000_000, "Betrag zu groß."));

/** Anfangsstände eines Jahres; `amount: null` löscht den gespeicherten, dann rechnet Haben vom Vorjahr weiter */
export const gbrCapitalOpeningsSchema = z
  .array(z.object({ partnerNumber: gbrPartnerNumberSchema, amount: centsSchema.nullable() }), "Anfangsstand ungültig.")
  .max(9999, "Zu viele Gesellschafter.")
  .refine((rows) => new Set(rows.map((row) => row.partnerNumber)).size === rows.length, "Jeden Gesellschafter einmal eintragen.");

export async function saveGbrCapitalOpenings(actor: string, year: number, input: z.input<typeof gbrCapitalOpeningsSchema>): Promise<void> {
  const parsed = gbrCapitalOpeningsSchema.safeParse(input);
  if (!parsed.success) throw new UserError(parsed.error.issues[0]?.message ?? "Anfangsstand ungültig.");
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new UserError("Jahr ungültig.");
  const o = schema.gbrCapitalOpenings;
  await withActor(actor, async (tx) => {
    if ((await loadCompany(tx)).rechtsform !== "gbr") throw new UserError("Kapitalkonten je Gesellschafter gibt es nur in der GbR.");
    const known = new Set((await listGbrPartners(tx)).map((p) => p.number));
    if (parsed.data.some((row) => !known.has(row.partnerNumber))) throw new UserError("Gesellschafter nicht gefunden.");
    for (const { partnerNumber, amount } of parsed.data) {
      if (amount === null) {
        await tx.delete(o).where(and(eq(o.year, year), eq(o.partnerNumber, partnerNumber)));
        continue;
      }
      await tx
        .insert(o)
        .values({ year, partnerNumber, amount })
        .onConflictDoUpdate({ target: [o.year, o.partnerNumber], set: { amount }, setWhere: sql`${o.amount} is distinct from excluded.amount` });
    }
  });
}

export interface Kapitalkonto {
  number: number;
  name: string;
  anfang: Cents;
  /** Anfangsstand genau für dieses Jahr gespeichert, nicht aus dem Vorjahr gerechnet */
  anfangGespeichert: boolean;
  gewinnanteil: Cents;
  einlagen: Cents;
  entnahmen: Cents;
  ende: Cents;
}

/** Erstes Jahr mit Buchungen; ohne Buchungen das angefragte */
async function erstesBuchungsjahr(year: number): Promise<number> {
  const [row] = await db.select({ min: sql<string | null>`min(${schema.journalEntries.date})` }).from(schema.journalEntries);
  return row?.min ? Math.min(year, await jahrDesTages(String(row.min))) : year;
}

/**
 * Kapitalkonten je Gesellschafter für das Jahr. Ein Gesellschafter beginnt im Jahr seines jüngsten gespeicherten
 * Anfangsstands, ohne einen im ersten Buchungsjahr mit 0 €; die Jahre dazwischen rechnet Haben mit ihren Gewinnanteilen
 * (Feststellung des Jahres) und Einlagen und Entnahmen. `ohneSchluessel` nennt die Jahre mit Gewinn oder Verlust, aber ohne
 * Verteilungsschlüssel: Dort fehlt der Gewinnanteil im Kapitalkonto. `ohneZuordnung` nennt je gerechnetem Jahr Einlagen
 * und Entnahmen ohne Gesellschafter (etwa aus der Zeit vor #2540): Sie fehlen im Kapitalkonto und in jedem Vortrag;
 * `stornoAus` nennt die Jahre früherer Buchungen, deren Storno darunter ist (zugeordnet wird dort).
 * `gewinn` ist der des angefragten Jahres, wenn der Aufrufer ihn schon hat.
 */
export async function gbrKapitalkonten(year: number, gewinn?: Cents) {
  const o = schema.gbrCapitalOpenings;
  const [partners, openings, erstes] = await Promise.all([
    listGbrPartners(),
    db.select({ year: o.year, partnerNumber: o.partnerNumber, amount: o.amount }).from(o).where(lte(o.year, year)),
    erstesBuchungsjahr(year),
  ]);
  const jungster = new Map<number, { year: number; amount: Cents }>();
  for (const opening of openings) {
    const bisher = jungster.get(opening.partnerNumber);
    if (!bisher || opening.year > bisher.year) jungster.set(opening.partnerNumber, { year: opening.year, amount: opening.amount });
  }
  const beginn = (number: number) => jungster.get(number)?.year ?? erstes;
  const start = Math.min(year, ...partners.map((p) => beginn(p.number)));
  const stand = new Map<number, Cents>();
  const ohneSchluessel: number[] = [];
  const ohneZuordnung: { year: number; einlagen: Cents; entnahmen: Cents; stornoAus: number[] }[] = [];
  let konten: Kapitalkonto[] = [];
  for (let y = start; y <= year; y++) {
    const report = await gbrReport(y, y === year && gewinn !== undefined ? gewinn : (await euerYear(y)).gewinn);
    if (report.gewinn !== 0 && report.gewichtSumme === 0) ohneSchluessel.push(y);
    const { einlagen, entnahmen } = report.ohneZuordnung;
    if (einlagen !== 0 || entnahmen !== 0) ohneZuordnung.push({ year: y, einlagen, entnahmen, stornoAus: await stornoJahreOhneZuordnung(y) });
    konten = partners.flatMap((p) => {
      if (y < beginn(p.number)) return [];
      const opening = jungster.get(p.number);
      const gespeichert = opening?.year === y;
      const anfang = gespeichert ? opening.amount : (stand.get(p.number) ?? 0);
      const row = report.rows.find((r) => r.number === p.number);
      const gewinnanteil = row?.gewinnanteil ?? 0;
      const einlagen = row?.einlagen ?? 0;
      const entnahmen = row?.entnahmen ?? 0;
      const ende = anfang + gewinnanteil + einlagen - entnahmen;
      stand.set(p.number, ende);
      return [{ ...p, anfang, anfangGespeichert: gespeichert, gewinnanteil, einlagen, entnahmen, ende }];
    });
  }
  return { year, konten, ohneSchluessel, ohneZuordnung };
}

export type GbrKapitalkonten = Awaited<ReturnType<typeof gbrKapitalkonten>>;
