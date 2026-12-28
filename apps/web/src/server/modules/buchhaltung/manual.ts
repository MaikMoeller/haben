import {
  ACCOUNTS,
  FREIE_STEUERSCHLUESSEL,
  type FreierSteuerschluessel,
  freieBuchungIssues,
  freieBuchungPosting,
  gewinnermittlungImJahr,
  manualPosting,
  manualPostingIssues,
  MANUAL_MAX_LINES,
  type PostingLine,
  type TaxCode,
  reverseManualPosting,
  zeilenImKontenrahmen,
  inCents,
  MONTHS,
  wirtschaftsjahrZu,
} from "@haben/core";
import { and, asc, eq, inArray, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { loadOwnAccountParents } from "../eigene-konten/index.ts";
import { gbrPartnerNumberSchema, gbrPartnerWahl, gbrPrivatZeilen, kleinunternehmerHistory, wirtschaftsjahrEinstellung } from "../stammdaten/index.ts";
import { formatDate } from "../../../lib/format.ts";
import { today } from "../../today.ts";
import { activeOpenings, lockOpenings, openingDependents } from "./eroeffnung.ts";
import { periodReported } from "./gemeldet.ts";
import { openBooks, post } from "./ledger.ts";

/*
 * Manuelle Buchungen (Umbuchungen) für GmbH und UG, auch im Einzelunternehmen und mit Steuerschlüssel (freie Buchungen, docs/adr/journal-als-quelle.md, Entscheidung 4). Sie haben keine eigene Tabelle: Die Buchung im Journal ist schon
 * festgeschrieben und versiegelt, die Herkunft „manuell“ und ihre eigene ID als sourceId genügen. Korrigiert wird per
 * Gegenbuchung (reversesId) wie überall im Hauptbuch.
 */

export class ManualEntryError extends UserError {}

const cents = inCents(z.number().int().min(0).max(100_000_000_00));

export const manualEntrySchema = z.object({
  /** Umbuchung oder Eröffnungsbuchung (Saldenvortrag aus der bisherigen Buchhaltung), siehe ManualKind in @haben/core */
  kind: z.enum(["umbuchung", "eroeffnung"]).default("umbuchung"),
  date: z.iso.date(),
  /** Buchungstext; bei einer Umbuchung ohne fremden Beleg ist er der Eigenbeleg */
  description: z.string().trim().min(3, "Buchungstext fehlt").max(300),
  lines: z
    .array(
      z.object({
        account: z.string().trim(),
        debit: cents,
        credit: cents,
        /** Steuerschlüssel einer freien Buchung; der Betrag der Zeile ist dann brutto */
        taxCode: z
          .enum(Object.keys(FREIE_STEUERSCHLUESSEL) as [FreierSteuerschluessel, ...FreierSteuerschluessel[]])
          .nullable()
          .default(null),
      }),
    )
    .min(2)
    .max(MANUAL_MAX_LINES),
  /** GbR: Gesellschafter einer Buchung auf ein Privatkonto (#2540); ohne steht sie in der Feststellung unter „ohne Zuordnung“ */
  partnerNumber: gbrPartnerNumberSchema.optional(),
});

export type ManualEntryInput = z.input<typeof manualEntrySchema>;

/** Ob eine Kreditkarte auf die Kreditkartenabrechnung bucht (#2615); dann führt „Bank“ das Konto */
export async function karteAufAbrechnung(q: Db | Tx = db): Promise<boolean> {
  const [karte] = await q
    .select({ id: schema.bankAccounts.id })
    .from(schema.bankAccounts)
    .where(and(eq(schema.bankAccounts.cardClearingAccount, true), isNull(schema.bankAccounts.excludedAt)))
    .limit(1);
  return karte !== undefined;
}

/**
 * Bucht eine manuelle Buchung. Eine freie Buchung (Einzelunternehmen oder mit Steuerschlüssel) liegt nicht in einem
 * gemeldeten Zeitraum.
 */
export async function createManualEntry(actor: string, input: ManualEntryInput, today: string): Promise<string> {
  const parsed = manualEntrySchema.parse(input);
  if (parsed.date > today) throw new ManualEntryError("Das Datum liegt in der Zukunft.");
  return withActor(actor, async (tx) => {
    const books = await openBooks(tx);
    const gewinnermittlung = gewinnermittlungImJahr(books, wirtschaftsjahrZu(parsed.date, wirtschaftsjahrEinstellung(books)).jahr);
    const bilanz = gewinnermittlung === "bilanz";
    if (!bilanz && parsed.kind === "eroeffnung") {
      throw new ManualEntryError("Eröffnungsbuchungen setzen Bilanzierung im Buchungsjahr voraus; bei der EÜR werden keine Bestände vorgetragen.");
    }
    const eigene = await loadOwnAccountParents(books.kontenrahmen, tx);
    const karte = await karteAufAbrechnung(tx);
    const issues = manualPostingIssues(parsed.lines, books.kontenrahmen, books.rechtsform, parsed.kind, gewinnermittlung, karte, eigene);
    if (parsed.kind === "eroeffnung") issues.push(...(await openingIssues(tx, parsed.date, books.wirtschaftsjahrBeginn)));
    const mitSchluessel = parsed.lines.some((l) => l.taxCode);
    if (!bilanz || mitSchluessel) {
      const kleinunternehmer = (await kleinunternehmerHistory(tx))(parsed.date);
      issues.push(
        ...freieBuchungIssues(parsed.lines, { kontenrahmen: books.kontenrahmen, rechtsform: books.rechtsform, gewinnermittlung, kleinunternehmer, eigene }),
      );
      if (await periodReported(tx, parsed.date)) issues.push("Der Zeitraum des Datums ist schon gemeldet; die Buchung gehört in den laufenden Zeitraum");
    }
    if (issues.length > 0) throw new ManualEntryError(`${issues.join(". ")}.`);
    const lines = mitSchluessel ? freieBuchungPosting(parsed.lines, books.kontenrahmen) : manualPosting(parsed.lines);
    return post(tx, books, {
      date: parsed.date,
      description: parsed.description,
      sourceType: parsed.kind === "eroeffnung" ? "eroeffnung" : "manuell",
      sourceId: crypto.randomUUID(),
      gbrPartnerNumber: await gbrPartnerWahl(tx, gbrPrivatZeilen(books, lines), parsed.partnerNumber),
      lines,
    });
  });
}

/**
 * Eine Eröffnung steht am ersten Tag des ersten Wirtschaftsjahres in Haben, beim Kalenderjahr am 1. Januar: Davor darf es keine Buchung geben, sonst trägt Haben die
 * Salden selbst vor (Saldenvortrag in der Saldenliste) und die Eröffnung zählte doppelt.
 */
async function openingIssues(tx: Tx, date: string, beginnMonat: number): Promise<string[]> {
  if (wirtschaftsjahrZu(date, { beginnMonat }).von !== date) return [`Eine Eröffnungsbuchung steht am 1. ${MONTHS[beginnMonat - 1]}`];
  const [earlier] = await tx.select({ id: schema.journalEntries.id }).from(schema.journalEntries).where(lt(schema.journalEntries.date, date)).limit(1);
  if (earlier) return [`Vor dem ${formatDate(date)} gibt es schon Buchungen; ihre Salden trägt Haben selbst vor`];
  // Die Eröffnung aus dem Stapel bringt alle Bestände der Schlussbilanz mit; eine weitere zählte sie doppelt
  const stapel = (await activeOpenings(tx)).find((o) => o.ausStapel);
  return stapel ? ["Die Eröffnung aus dem DATEV-Stapel enthält schon alle Bestände; für eine Änderung sie stornieren und neu eröffnen"] : [];
}

/** Die manuelle Buchung, gesperrt bis zum Ende der Transaktion: zwei gleichzeitige Stornos sehen einander */
async function lockedManualEntry(tx: Tx, entryId: string) {
  const [entry] = await tx
    .select()
    .from(schema.journalEntries)
    .where(and(eq(schema.journalEntries.id, entryId), inArray(schema.journalEntries.sourceType, ["manuell", "eroeffnung"])))
    .for("update");
  if (!entry) throw new ManualEntryError("Manuelle Buchung nicht gefunden.");
  if (entry.reversesId) throw new ManualEntryError("Eine Gegenbuchung lässt sich nicht stornieren.");
  const [already] = await tx.select({ id: schema.journalEntries.id }).from(schema.journalEntries).where(eq(schema.journalEntries.reversesId, entryId));
  if (already) throw new ManualEntryError("Die Buchung ist bereits storniert.");
  return entry;
}

/**
 * Prüfung vor dem Storno einer Eröffnung, die die Kasse bebucht (aus dem DATEV-Stapel): Das Kassenbuch zählt den
 * Bestand zum Anfangsbestand. Das Kassenbuch führt das Modul Bank und Kasse; es reicht die Prüfung herein.
 */
export type CashReversalCheck = (tx: Tx, date: string, amount: number) => Promise<void>;

/**
 * Eine Eröffnung, auf die Übernahmen ohne eigene Buchung oder Anlagen bauen, bleibt stehen: Ihr Storno nähme deren
 * Bestände mit, und eine neue Eröffnung brächte sie nicht zurück. Sperrt vorher wie Übernahme und Eröffnung (nach der Kasse).
 */
async function assertNoDependents(tx: Tx, entryId: string): Promise<void> {
  await lockOpenings(tx);
  const [beginn] = await tx
    .select({ id: schema.accountingTransitions.id })
    .from(schema.accountingTransitions)
    .where(eq(schema.accountingTransitions.openingEntryId, entryId));
  if (beginn) throw new ManualEntryError("Die Eröffnung ist Teil der festgeschriebenen Gewinnermittlung und lässt sich nicht einzeln stornieren.");
  const { uebernahmen, anlagen } = await openingDependents(tx, entryId);
  const gruende = [
    ...(uebernahmen > 0
      ? [`${uebernahmen === 1 ? "ein übernommener offener Posten steht" : `${uebernahmen} übernommene offene Posten stehen`} nur in ihr`]
      : []),
    ...(anlagen > 0 ? [`${anlagen === 1 ? "eine Anlage verweist" : `${anlagen} Anlagen verweisen`} auf sie`] : []),
  ];
  if (gruende.length > 0) throw new ManualEntryError(`Die Eröffnung lässt sich nicht stornieren: ${gruende.join(", ")}.`);
}

/**
 * Storniert eine manuelle Buchung mit einer Gegenbuchung am selben Tag, damit sie im selben Zeitraum aufgeht; Steuerschlüssel
 * und Bemessungsgrundlagen dreht sie mit. Eine freie Buchung (mit Steuerschlüssel oder im Einzelunternehmen), deren Zeitraum
 * schon gemeldet ist oder die in einem anderen Kontenrahmen gebucht ist, storniert sie am Tag `todayDate`, mit den Konten
 * derselben Rolle im neuen Kontenrahmen. Sonst lehnt das Hauptbuch einen Tag in einem Jahr mit anderem Kontenrahmen ab.
 * Bebucht sie die Kasse, prüft `checkCash`, dass der Kassenbestand ohne sie an keinem Tag negativ wird; ohne Prüfung wird
 * sie nicht storniert.
 */
export async function reverseManualEntry(actor: string, entryId: string, checkCash?: CashReversalCheck, todayDate = today()): Promise<string> {
  return withActor(actor, async (tx) => {
    const entry = await lockedManualEntry(tx, entryId);
    const books = await openBooks(tx);
    const gelesen = await tx
      .select({
        account: schema.journalLines.account,
        debit: schema.journalLines.debit,
        credit: schema.journalLines.credit,
        taxCode: schema.journalLines.taxCode,
        basis: schema.journalLines.basis,
        kost1: schema.journalLines.kost1,
        kost2: schema.journalLines.kost2,
      })
      .from(schema.journalLines)
      .where(eq(schema.journalLines.entryId, entryId))
      .orderBy(asc(schema.journalLines.id));
    // Die Zeilen schrieb ledger.post, ihre Steuerschlüssel sind solche aus TaxCode
    const lines: PostingLine[] = gelesen.map((l) => ({ ...l, taxCode: l.taxCode as TaxCode | null }));
    const kasse = lines.filter((l) => l.account === ACCOUNTS[entry.kontenrahmen].kasse).reduce((sum, l) => sum + l.debit - l.credit, 0);
    if (kasse !== 0) {
      if (!checkCash) throw new ManualEntryError("Die Buchung bebucht die Kasse; der Storno braucht die Prüfung des Kassenbuchs.");
      await checkCash(tx, entry.date, -kasse);
    }
    if (entry.sourceType === "eroeffnung") await assertNoDependents(tx, entry.id);
    const jahr = wirtschaftsjahrZu(entry.date, wirtschaftsjahrEinstellung(books)).jahr;
    const frei = entry.sourceType === "manuell" && (gewinnermittlungImJahr(books, jahr) === "euer" || lines.some((l) => l.taxCode));
    const laufend = frei && (entry.kontenrahmen !== books.kontenrahmen || (await periodReported(tx, entry.date)));
    const zeilen = laufend ? zeilenImKontenrahmen(entry.kontenrahmen, books.kontenrahmen, lines) : lines;
    if (!zeilen) {
      throw new ManualEntryError(
        `Die Buchung ist im Kontenrahmen ${entry.kontenrahmen} gebucht, eingestellt ist jetzt ${books.kontenrahmen}; nicht jedes Konto hat dort eine eindeutige Entsprechung.`,
      );
    }
    return post(tx, books, {
      date: laufend && todayDate > entry.date ? todayDate : entry.date,
      description: `Storno: ${entry.description}`,
      sourceType: entry.sourceType,
      sourceId: entry.sourceId,
      reversesId: entry.id,
      lines: reverseManualPosting(zeilen),
    });
  });
}
