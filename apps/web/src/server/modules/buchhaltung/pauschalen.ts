import { isEinzelunternehmen, kalenderjahrZeitraum, kalenderjahr } from "@haben/core";
import { UserError } from "../../errors.ts";
import {
  ACCOUNTS,
  auslandsorte,
  auslandsSaetze,
  entfernungspauschale,
  fahrtKilometergeld,
  fahrzeugLabel,
  homeofficeSatz,
  jahrespauschaleArbeitszimmer,
  jahrespauschaleNochNicht,
  MONTHS,
  PAUSCHALE_KONTEN,
  REISETAG_LABEL,
  verpflegungBetrag,
  verpflegungSaetze,
  type Cents,
  type Kontenrahmen,
  type PauschaleArt,
  type PostingLine,
} from "@haben/core";
import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { land } from "../../../lib/land.ts";
import { reverseLinesIn } from "./gegenbuchung.ts";
import { openBooks, post } from "./ledger.ts";
import { tagespauschaleAusschlussAus } from "./pauschalen-ausschluss.ts";
import { db, schema, type Tx } from "../../db/index.ts";

/**
 * Pauschalen ohne Beleg: Homeoffice-Tagespauschale und Entfernungspauschale je Monat, Fahrten mit dem
 * Privatfahrzeug und Verpflegungsmehraufwand je Reisetag. Jede Pauschale ist eine festgeschriebene Buchung Aufwand an
 * Privateinlage; aufgehoben wird per Storno (Gegenzeile und Gegenbuchung).
 */

export class PauschaleError extends UserError {}

export type Pauschale = typeof schema.pauschalen.$inferSelect;

/** Eine Transaktion zur Zeit legt Pauschalen an oder storniert sie, damit die Höchstzahl der Homeoffice-Tage und die Tage je Monat halten */
const sqlLock = sql`select pg_advisory_xact_lock(hashtext('haben.pauschalen'))`;

const isoDate = z.iso.date();
const description = z.string().trim().max(300);

export const pauschaleInputSchema = z.discriminatedUnion("art", [
  z.object({
    art: z.literal("homeoffice"),
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Monat fehlt"),
    tage: z.number().int().min(1, "Mindestens ein Tag").max(31),
    description: description.default(""),
  }),
  z.object({
    art: z.literal("fahrt"),
    date: isoDate,
    description: description.min(1, "Anlass und Ziel fehlen"),
    km: z.number().positive("Kilometer fehlen").max(5000),
    // Die Fahrzeugarten kommen vom Kilometergeld des Landes (#2359); ob es einen Satz gibt, prüft prepare
    fahrzeug: z.string().trim().min(1, "Fahrzeug fehlt").max(40),
    hinUndZurueck: z.boolean().default(true),
  }),
  z.object({
    art: z.literal("verpflegung"),
    date: isoDate,
    description: description.min(1, "Anlass und Ort fehlen"),
    tag: z.enum(["eintaegig", "anreise", "abreise", "ganztag"]),
    // Land oder Ort aus dem BMF-Schreiben des Jahres (auslandsorte), leer im Inland; ob es ihn gibt, prüft prepare
    ausland: z.string().trim().max(120).default(""),
  }),
  z.object({
    art: z.literal("arbeitszimmer"),
    // Einmal je Jahr, nicht je Monat: die Pauschale ersetzt zwölf Monatsbeträge (§ 4 Abs. 5 Satz 1 Nr. 6b EStG)
    jahr: z.number().int().min(2023, "Die Jahrespauschale gibt es erst ab 2023").max(2100),
    // Die Monate selbst, nicht nur ihre Anzahl: Der Ausschluss der Tagespauschale gilt nur für die Monate mit
    // Mittelpunkt (Nr. 6c Satz 3 sagt "soweit"), dafür muss Haben wissen, welche es sind.
    monate: z.array(z.number().int().min(1).max(12)).min(1, "Mindestens ein Monat").max(12),
    description: description.default(""),
  }),
  z.object({
    art: z.literal("entfernung"),
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Monat fehlt"),
    tage: z.number().int().min(1, "Mindestens ein Tag").max(31),
    // Nur volle Kilometer der einfachen Strecke zählen (§ 9 Abs. 1 Satz 3 Nr. 4 Satz 1 EStG)
    km: z.number().min(1, "Mindestens ein voller Kilometer").max(5000),
    betriebsstaette: z.string().trim().min(1, "Betriebsstätte fehlt").max(300),
  }),
]);

export type PauschaleInput = z.input<typeof pauschaleInputSchema>;

const monatsName = (monat: number): string => MONTHS[monat - 1] ?? String(monat);

const lastDayOfMonth = (month: string) => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

const daysInMonth = (month: string) => Number(lastDayOfMonth(month).slice(8, 10));

const nextMonth = (month: string) => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};

const germanMonth = (month: string) =>
  new Intl.DateTimeFormat("de-DE", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));

const formatKm = (km: number) => new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 }).format(km);

/** Tage einer Art (Homeoffice, Wege zur Betriebsstätte) in einem Zeitraum nach Storno (Stornozeilen zählen negativ) */
async function tageEinerArt(tx: Tx, art: "homeoffice" | "entfernung", from: string, to: string): Promise<number> {
  const rows = await tx
    .select({ amount: schema.pauschalen.amount, details: schema.pauschalen.details })
    .from(schema.pauschalen)
    .where(and(eq(schema.pauschalen.art, art), gte(schema.pauschalen.date, from), lt(schema.pauschalen.date, to)));
  return rows.reduce((sum, r) => sum + Math.sign(r.amount) * Number(r.details.tage ?? 0), 0);
}

export type { PauschaleZeile } from "./pauschalen-ausschluss.ts";
// Die Ausschlussrechnung liegt in einem eigenen Modul, damit diese Datei unter der Größengrenze bleibt.
// Der Re-Export hält Aufrufer und Tests beim alten Pfad.
export { jahrespauschaleBetrag, tagespauschaleAusschluss, tagespauschaleAusschlussAus } from "./pauschalen-ausschluss.ts";

interface Prepared {
  art: PauschaleArt;
  date: string;
  description: string;
  // Die Monate der Jahrespauschale stehen als Liste darin, die übrigen Arten als einzelne Werte
  details: Record<string, string | number | boolean | number[]>;
  amount: Cents;
  /** Buchungstext */
  text: string;
}

/** Jahrespauschale Arbeitszimmer (§ 4 Abs. 5 Satz 1 Nr. 6b EStG): einmal je Jahr, am 31.12. gebucht */
async function prepareArbeitszimmer(tx: Tx, input: Extract<z.output<typeof pauschaleInputSchema>, { art: "arbeitszimmer" }>, today: string): Promise<Prepared> {
  const zuFrueh = jahrespauschaleNochNicht(input.jahr, today);
  if (zuFrueh) throw new PauschaleError(zuFrueh);
  const monate = [...new Set(input.monate)].sort((a, b) => a - b);
  const betrag = jahrespauschaleArbeitszimmer(input.jahr, monate);
  if (betrag === 0) throw new PauschaleError("Die Jahrespauschale für das Arbeitszimmer gibt es erst ab 2023.");
  // Nur einmal je Jahr, und nach einem Storno wieder: Ein Storno ist eine eigene Zeile mit reversesId,
  // die aufgehobene zählt nicht mehr
  const zeilen = await tx
    .select({ id: schema.pauschalen.id, reversesId: schema.pauschalen.reversesId })
    .from(schema.pauschalen)
    .where(
      and(
        eq(schema.pauschalen.art, "arbeitszimmer"),
        gte(schema.pauschalen.date, kalenderjahrZeitraum(input.jahr).von),
        lt(schema.pauschalen.date, kalenderjahrZeitraum(input.jahr + 1).von),
      ),
    );
  const aufgehoben = new Set(zeilen.flatMap((z) => (z.reversesId ? [z.reversesId] : [])));
  if (zeilen.some((z) => !z.reversesId && !aufgehoben.has(z.id))) {
    throw new PauschaleError(`Für ${input.jahr} ist die Jahrespauschale schon gebucht. Hebe sie auf, statt sie ein zweites Mal zu buchen.`);
  }
  return {
    art: "arbeitszimmer",
    date: kalenderjahrZeitraum(input.jahr).bis,
    description: input.description,
    details: { jahr: input.jahr, monate },
    amount: betrag,
    text: `Arbeitszimmer ${input.jahr}: Jahrespauschale, ${monate.length} Monat${monate.length === 1 ? "" : "e"} (${monate.map(monatsName).join(", ")})`,
  };
}

async function prepare(tx: Tx, input: z.output<typeof pauschaleInputSchema>, today: string): Promise<Prepared> {
  switch (input.art) {
    case "homeoffice": {
      const year = kalenderjahr(input.month);
      const satz = homeofficeSatz(year);
      if (!satz) throw new PauschaleError("Die Homeoffice-Pauschale gibt es erst ab 2020.");
      if (input.month > today.slice(0, 7)) throw new PauschaleError("Der Monat liegt in der Zukunft.");
      const date = lastDayOfMonth(input.month);
      const imMonat = await tageEinerArt(tx, "homeoffice", `${input.month}-01`, `${nextMonth(input.month)}-01`);
      if (imMonat + input.tage > daysInMonth(input.month)) {
        throw new PauschaleError(`Der ${germanMonth(input.month)} hat nur ${daysInMonth(input.month)} Tage; eingetragen sind schon ${imMonat}.`);
      }
      const imJahr = await tageEinerArt(tx, "homeoffice", kalenderjahrZeitraum(year).von, kalenderjahrZeitraum(year + 1).von);
      if (imJahr + input.tage > satz.maxTage) {
        throw new PauschaleError(`Für ${year} gibt es die Pauschale für höchstens ${satz.maxTage} Tage; eingetragen sind schon ${imJahr}.`);
      }
      return {
        art: "homeoffice",
        date,
        description: input.description,
        details: { tage: input.tage },
        amount: input.tage * satz.proTag,
        text: `Homeoffice ${germanMonth(input.month)}: ${input.tage} Tag${input.tage === 1 ? "" : "e"}`,
      };
    }
    case "fahrt": {
      if (input.date > today) throw new PauschaleError("Das Datum liegt in der Zukunft.");
      // Dieselbe Rechnung wie im Formular: Strecke auf eine Nachkommastelle, Satz des Landes für Datum und Fahrzeug
      const fahrt = fahrtKilometergeld(land.kilometergeld, { datum: input.date, km: input.km, fahrzeug: input.fahrzeug, hinUndZurueck: input.hinUndZurueck });
      if (!fahrt) throw new PauschaleError("Für dieses Datum und Fahrzeug gibt es keinen Kilometersatz.");
      return {
        art: "fahrt",
        date: input.date,
        description: input.description,
        // Satz und Rechtsstand bleiben an der Buchung, auch wenn sich der Satz später ändert
        details: { km: fahrt.einfach / 1000, fahrzeug: input.fahrzeug, hinUndZurueck: input.hinUndZurueck, satz: fahrt.satz, stand: fahrt.stand },
        amount: fahrt.betrag,
        text: `Fahrt ${input.description}: ${formatKm(fahrt.strecke / 1000)} km ${fahrzeugLabel(land.kilometergeld, input.fahrzeug)}`,
      };
    }
    case "entfernung": {
      const year = kalenderjahr(input.month);
      if (input.month > today.slice(0, 7)) throw new PauschaleError("Der Monat liegt in der Zukunft.");
      const imMonat = await tageEinerArt(tx, "entfernung", `${input.month}-01`, `${nextMonth(input.month)}-01`);
      if (imMonat + input.tage > daysInMonth(input.month)) {
        throw new PauschaleError(`Der ${germanMonth(input.month)} hat nur ${daysInMonth(input.month)} Tage; eingetragen sind schon ${imMonat}.`);
      }
      const km = Math.floor(input.km);
      return {
        art: "entfernung",
        date: lastDayOfMonth(input.month),
        description: input.betriebsstaette,
        details: { tage: input.tage, km, betriebsstaette: input.betriebsstaette },
        amount: entfernungspauschale(year, input.tage, km),
        text: `Wege zur Betriebsstätte ${germanMonth(input.month)}: ${input.tage} Tag${input.tage === 1 ? "" : "e"} × ${km} km, ${input.betriebsstaette}`,
      };
    }
    case "arbeitszimmer":
      return prepareArbeitszimmer(tx, input, today);
    case "verpflegung": {
      if (input.date > today) throw new PauschaleError("Das Datum liegt in der Zukunft.");
      const year = kalenderjahr(input.date);
      const ausland = input.ausland ? auslandsSaetze(year, input.ausland) : null;
      if (input.ausland && !ausland) throw new PauschaleError(`Für „${input.ausland}“ kennt Haben ${year} keinen Satz aus dem BMF-Schreiben.`);
      const amount = verpflegungBetrag(ausland ?? verpflegungSaetze(year), input.tag);
      return {
        art: "verpflegung",
        date: input.date,
        description: input.description,
        // Land und Fundstelle bleiben am Eigenbeleg (Archiv, pauschalen.csv)
        details: { tag: input.tag, ...(ausland && { ausland: ausland.name, quelle: ausland.quelle }) },
        amount,
        text: `Verpflegung ${input.description}: ${REISETAG_LABEL[input.tag]}${ausland ? `, ${ausland.name}` : ""}`,
      };
    }
  }
}

/** Bücher für eine Pauschale: Sie ersetzen Ausgaben des Inhabers (Gegenkonto Privateinlage); eine GmbH erstattet sie dem Gesellschafter mit Beleg */
async function pauschalenBuecher(tx: Tx) {
  const books = await openBooks(tx);
  if (!isEinzelunternehmen(books.rechtsform)) throw new PauschaleError("Pauschalen gibt es nur im Einzelunternehmen.");
  return books;
}

/** Bucht eine Pauschale: Aufwand an Privateinlage */
async function postEntry(tx: Tx, input: { id: string; art: PauschaleArt; date: string; text: string; amount: Cents }): Promise<string> {
  const books = await pauschalenBuecher(tx);
  // Die Jahrespauschale trägt eine eigene Herkunft: Mit "pauschale" würde 4288 beim Auswerten zu 4287 umgebogen und
  // landete in E6006405 statt in E6003101 (§ 4 Abs. 5 Satz 1 Nr. 6b gegen Nr. 6c EStG)
  const sourceType = input.art === "arbeitszimmer" ? "pauschaleArbeitszimmer" : "pauschale";
  return post(tx, books, {
    date: input.date,
    description: input.text,
    sourceType,
    sourceId: input.id,
    lines: [
      { account: PAUSCHALE_KONTEN[input.art][books.kontenrahmen].konto, debit: input.amount, credit: 0, taxCode: null },
      { account: ACCOUNTS[books.kontenrahmen].privateinlagen, debit: 0, credit: input.amount, taxCode: null },
    ],
  });
}

/**
 * Gegenbuchung mit den Konten der ursprünglichen Buchung: Eine Homeoffice-Pauschale von vor #2015 steht auf dem Konto des
 * Arbeitszimmers, ihr Storno bucht dorthin zurück und nicht auf das heutige Konto
 */
async function postReversal(tx: Tx, input: { id: string; text: string; buchung: typeof schema.journalEntries.$inferSelect }): Promise<string> {
  const books = await pauschalenBuecher(tx);
  const { buchung } = input;
  const zeilen = await tx
    .select({
      account: schema.journalLines.account,
      debit: schema.journalLines.debit,
      credit: schema.journalLines.credit,
      taxCode: schema.journalLines.taxCode,
      basis: schema.journalLines.basis,
    })
    .from(schema.journalLines)
    .where(eq(schema.journalLines.entryId, buchung.id));
  return post(tx, books, {
    date: buchung.date,
    description: input.text,
    // Die Herkunft der aufgehobenen Buchung: Eine Gegenbuchung mit "pauschale" würde bei der Jahrespauschale zu 4287
    // umgebogen und minderte dort die Tagespauschale, während der Ursprung in E6003101 stehen bliebe
    sourceType: buchung.sourceType as typeof schema.journalEntries.$inferInsert.sourceType,
    sourceId: input.id,
    reversesId: buchung.id,
    lines: reverseLinesIn(
      buchung.kontenrahmen as Kontenrahmen,
      books.kontenrahmen,
      zeilen.map((l) => ({ ...l, taxCode: l.taxCode as PostingLine["taxCode"] })),
    ),
  });
}

/** Trägt eine Pauschale ein und bucht sie */
export async function createPauschale(actor: string, input: PauschaleInput, today: string): Promise<Pauschale> {
  const parsed = pauschaleInputSchema.parse(input);
  return withActor(actor, async (tx) => {
    await tx.execute(sqlLock);
    const p = await prepare(tx, parsed, today);
    const id = crypto.randomUUID();
    const journalEntryId = await postEntry(tx, { id, art: p.art, date: p.date, text: p.text, amount: p.amount });
    const [row] = await tx
      .insert(schema.pauschalen)
      .values({ id, art: p.art, date: p.date, description: p.description, details: p.details, amount: p.amount, journalEntryId })
      .returning();
    return row!;
  });
}

/** Hebt eine Pauschale per Gegenzeile und Gegenbuchung am selben Tag auf */
export async function reversePauschale(actor: string, id: string): Promise<void> {
  await withActor(actor, async (tx) => {
    await tx.execute(sqlLock);
    const [original] = await tx.select().from(schema.pauschalen).where(eq(schema.pauschalen.id, id));
    if (!original || original.reversesId) throw new PauschaleError("Pauschale nicht gefunden.");
    const [already] = await tx.select({ id: schema.pauschalen.id }).from(schema.pauschalen).where(eq(schema.pauschalen.reversesId, id));
    if (already) throw new PauschaleError("Die Pauschale ist bereits storniert.");
    const [entry] = await tx.select().from(schema.journalEntries).where(eq(schema.journalEntries.id, original.journalEntryId));
    if (!entry) throw new PauschaleError("Die Buchung der Pauschale fehlt.");
    const reversalId = crypto.randomUUID();
    const journalEntryId = await postReversal(tx, { id: reversalId, text: `Storno: ${entry.description}`, buchung: entry });
    await tx.insert(schema.pauschalen).values({
      id: reversalId,
      art: original.art,
      date: original.date,
      description: original.description,
      details: original.details,
      amount: -original.amount,
      reversesId: original.id,
      journalEntryId,
    });
  });
}

/** Pauschalen eines Jahres, neueste zuerst, mit Summen je Art, den Homeoffice-Tagen und den Auslandssätzen des Jahres */
export async function listPauschalen(year: number) {
  const rows = await db
    .select()
    .from(schema.pauschalen)
    .where(and(gte(schema.pauschalen.date, kalenderjahrZeitraum(year).von), lt(schema.pauschalen.date, kalenderjahrZeitraum(year + 1).von)))
    .orderBy(asc(schema.pauschalen.date), asc(schema.pauschalen.createdAt));
  const reversed = new Set(rows.flatMap((r) => (r.reversesId ? [r.reversesId] : [])));
  const active = rows.filter((r) => !r.reversesId && !reversed.has(r.id));
  const sum = (art: PauschaleArt) => active.filter((r) => r.art === art).reduce((s, r) => s + r.amount, 0);
  const satz = homeofficeSatz(year);
  // Record statt vier fester Schlüssel: Eine neue Art fällt sonst still aus Summe und Kacheln, ohne Typfehler
  const totals = Object.fromEntries(Object.keys(PAUSCHALE_KONTEN).map((art) => [art, sum(art as PauschaleArt)])) as Record<PauschaleArt, Cents>;
  const gezahlt = Object.values(totals).reduce((s, betrag) => s + betrag, 0);
  // Der Ausschluss mindert die Anlage EÜR, nicht die gebuchte Pauschale. Damit die Seite nicht zwei Zahlen für dieselbe
  // Größe nennt wie die EÜR, steht hier beides getrennt: die einkommenswirksame Summe und der Anteil daneben (#3151).
  const ausschluss = tagespauschaleAusschlussAus(rows);
  return {
    year,
    entries: rows
      .filter((r) => !r.reversesId)
      .map((r) => ({ ...r, storniert: reversed.has(r.id) }))
      .reverse(),
    totals,
    ausschluss,
    summe: { gezahlt, einkommenswirksam: gezahlt - ausschluss.betrag },
    homeoffice: {
      tage: active.filter((r) => r.art === "homeoffice").reduce((s, r) => s + Number(r.details.tage ?? 0), 0),
      maxTage: satz?.maxTage ?? 0,
      proTag: satz?.proTag ?? 0,
    },
    // Die Länder kommen mit den Daten statt aus @haben/core, damit nicht jedes Jahr im Bundle des Browsers steht
    auslandsorte: auslandsorte(year),
  };
}
