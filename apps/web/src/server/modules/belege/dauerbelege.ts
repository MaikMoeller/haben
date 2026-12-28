/**
 * Dauerbelege (Roadmap Platz 8): Vorlagen für wiederkehrende Ausgaben wie Miete, Versicherung, Leasing oder Abos. Vorbild
 * ist der Dauerbeleg in Lexware Office (help.lexware.de, „Regelmäßige Buchungen: So legst du Dauerbelege an“): einmal mit
 * Vertragsdokument, Vertragspartner, Kategorie, Intervall und Start erfassen, Änderungen gelten für künftige Belege,
 * deaktivieren hält ihn an. Anders als dort bucht Haben nichts selbst: Jeder Termin wird ein Beleg „Zu prüfen“
 * (dauerbelege-lauf.ts). Der Vertragsbeginn (`startDate`) ist ein eigenes, optionales Feld für den Vertragszeitraum und
 * steuert den Lauf nicht (#3274): Termine kommen allein aus `nextDate`, `recurrence` und `endDate`.
 */
import { neueDateiSeit } from "./dauerbeleg-datei.ts";
import { mapSevRecurringVoucher, type SevDauerbeleg, type SevVoucher, type SevVoucherPos } from "@haben/import";
import {
  dauerbelegProbleme,
  kategorienMit,
  PRIVATENTNAHME,
  type ExpenseCategory,
  terminAbStichtag,
  vorschauTermine,
  type DauerbelegStatus,
  RECURRENCE_KEYS,
  type Recurrence,
  recurrenceParts,
  inCents,
  inBasisPoints,
  allocationSchema,
} from "@haben/core";
import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { deliverSoon } from "../ablage/index.ts";
import { removeFiles } from "../../datei-entfernen.ts";
import { withActor } from "../../db/actor.ts";
import { fileInUse, lockFileUse } from "../../db/file-in-use.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { sha256Of, sniff, storeFile } from "../../storage.ts";
import { laufzeitSpalten, vertragslaufzeitSchema } from "../../../lib/vertragslaufzeit-eingabe.ts";
import { contactRoleProblem } from "../stammdaten/index.ts";
import { pruefeBelegKostenstellen } from "./beleg-kostenstellen.ts";
import { documentFileProblem } from "./belegdatei.ts";
import { pruefeVorlagenKonten } from "./dauerbeleg-konten.ts";

export type Dauerbeleg = typeof schema.recurringDocuments.$inferSelect;

export class DauerbelegError extends UserError {}

const isoDate = z.iso.date();
const cents = inCents(z.number().int().min(0).max(100_000_000_00));

/** Kategorien einer Position der Vorlage: die der Dauerbelege und die Entnahme (#1975) */
const POSITION_KATEGORIEN: [ExpenseCategory, ...ExpenseCategory[]] = (() => {
  const alle = [...kategorienMit("dauerbeleg"), PRIVATENTNAHME];
  return [alle[0]!, ...alle.slice(1)];
})();

export const dauerbelegInputSchema = z.object({
  name: z.string().trim().min(1, "Bezeichnung fehlt").max(200),
  supplierName: z.string().trim().min(1, "Lieferant fehlt").max(200),
  supplierUstId: z.string().trim().max(20).default(""),
  supplierContactId: z.uuid().nullable().default(null),
  reference: z.string().trim().max(100).default(""),
  payment: z.enum(["bank", "privat", "kasse"]),
  /**
   * Positionen der Vorlage (#1975): je Zeile Satz, Netto, Steuer und Kategorie, dazu die Beschreibung. Den Privatanteil
   * trägt eine Zeile mit der Kategorie `privatentnahme`.
   */
  amounts: z
    .array(
      z.object({
        taxRate: inBasisPoints(z.union([z.literal(1900), z.literal(700), z.literal(0)])),
        net: cents,
        tax: cents,
        category: z.enum(POSITION_KATEGORIEN, "Jede Position braucht eine Kategorie."),
        description: z.string().trim().max(200).default(""),
        /** Eigenes Sachkonto zur Kategorie, geprüft wie am Beleg (#3673) */
        ownAccountId: z.uuid().nullable().optional(),
        kost1Id: z.uuid().nullable().optional(),
        kost2Id: z.uuid().nullable().optional(),
        /** Stabiler Schlüssel der Zeile; fehlt er (neue Zeile), vergibt ihn das Speichern */
        key: z.uuid().optional(),
        /** Nur an einer Entnahme: Schlüssel der Zeile, zu der sie gehört (geprüft in dauerbelegProbleme) */
        parentKey: z.uuid().nullable().optional(),
        /** Nur an einer Entnahme: die Fläche, aus der ihr Betrag entstand (#2812, wie `document_splits.allocation`) */
        allocation: allocationSchema.nullable().optional(),
      }),
    )
    .min(1, "Beträge fehlen")
    .max(20),
  taxShown: z.boolean(),
  /** Kleinbetragsrechnung: Endbetrag mit Steuersatz, höchstens 250 € je Termin (§ 33 UStDV, #1101) */
  kleinbetrag: z.boolean().default(false),
  note: z.string().max(2000).default(""),
  /** Abstand als Dauer nach ISO 8601, etwa P1W oder P1M (#1691) */
  recurrence: z.enum(RECURRENCE_KEYS, { error: "Intervall nicht unterstützt." }),
  nextDate: isoDate,
  /** Ankertag für die Folgetermine, 1–31 (#3390); fehlt er, gilt der Tag von `nextDate` wie bisher */
  anchorDay: z.number().int().min(1, "Ankertag muss zwischen 1 und 31 liegen.").max(31, "Ankertag muss zwischen 1 und 31 liegen.").optional(),
  /** Vertragsbeginn (gilt ab), optional: `undefined` heißt unverändert, `null` leer (#3274) */
  startDate: isoDate.nullable().optional(),
  endDate: isoDate.nullable(),
  dueDays: z.number().int().min(0).max(120).default(0),
  /** Laufzeit und Kündigung des Vertrags (#4050) */
  laufzeit: vertragslaufzeitSchema.optional(),
});

export type DauerbelegInput = z.input<typeof dauerbelegInputSchema>;

/** Vertrag oder Dauerrechnung: dieselben Dateitypen wie ein Beleg */
export interface DauerbelegFile {
  bytes: Uint8Array;
  filename: string;
}

/** Felder aus der Eingabe; Ankertag aus dem Feld, sonst aus dem nächsten Termin wie bei wiederkehrenden Rechnungen (#3390) */
function values(raw: DauerbelegInput) {
  const { laufzeit, ...input } = dauerbelegInputSchema.parse(raw);
  const problems = dauerbelegProbleme({ ...input, minTermEnd: laufzeit?.minTermEnd });
  if (problems.length > 0) throw new DauerbelegError(problems.join(" "));
  return {
    ...input,
    ...laufzeitSpalten(laufzeit),
    // Jede Zeile behält ihren Schlüssel, damit ein Verweis darauf ein Verschieben der Zeilen übersteht (#1975)
    amounts: input.amounts.map((a) => ({ ...a, key: a.key ?? randomUUID() })),
    supplierUstId: input.supplierUstId.replace(/\s/g, "").toUpperCase(),
    anchorDay: input.anchorDay ?? Number(input.nextDate.slice(8, 10)),
    updatedAt: new Date(),
  };
}

/** Nur eine neue Zuordnung wird geprüft: ein Kontakt, der inzwischen kein Lieferant mehr ist, bleibt an der Vorlage */
async function checkSupplier(tx: Tx, contactId: string | null, previous: string | null = null): Promise<void> {
  if (!contactId || contactId === previous) return;
  const problem = await contactRoleProblem(tx, contactId, "lieferant", "Lieferant nicht gefunden.");
  if (problem) throw new DauerbelegError(problem);
}

/** Prüft die Datei und legt sie im Dokumentenspeicher ab; die Sperre hält, bis die Zeile sie nutzt */
export async function storeContract(tx: Tx, file: DauerbelegFile) {
  const problem = documentFileProblem(file);
  if (problem) throw new DauerbelegError(problem.message);
  const sha256 = sha256Of(file.bytes);
  await lockFileUse(tx, sha256);
  await storeFile(file.bytes);
  return { sha256, filename: file.filename.slice(0, 200), mimeType: sniff(file.bytes)!.mimeType, size: file.bytes.byteLength };
}

/** Die Datei, wenn nach dem Ersetzen oder Löschen niemand sie mehr nutzt, sonst null; in derselben Transaktion fragen. Entfernt wird sie nach dem Commit (removeFiles). */
export async function unusedFile(tx: Tx, sha256: string): Promise<string | null> {
  await lockFileUse(tx, sha256);
  return (await fileInUse(tx, sha256)) ? null : sha256;
}

/**
 * Laufende zuerst, dann pausierte, beendete zuletzt, darin nach nächstem Termin: Den Termin zeigt die Liste nur bei
 * laufenden. Bei gleichem Termin nach Namen und id, sonst hinge die Reihenfolge an der Tabelle
 */
export async function listDauerbelege() {
  const r = schema.recurringDocuments;
  const rows = await db
    .select({
      vorlage: r,
      belege: count(schema.documents.id),
      zuPruefen: sql<number>`count(*) filter (where ${schema.documents.status} = 'neu')::int`,
    })
    .from(r)
    .leftJoin(schema.documents, eq(schema.documents.recurringDocumentId, r.id))
    .groupBy(r.id)
    .orderBy(sql`${r.status} = 'beendet'`, sql`${r.status} = 'pausiert'`, asc(r.nextDate), asc(r.name), asc(r.id));
  return rows.map(({ vorlage: { sevdeskRaw: _raw, ...vorlage }, ...rest }) => ({ vorlage, ...rest }));
}

export async function getDauerbeleg(id: string) {
  const [row] = await db.select().from(schema.recurringDocuments).where(eq(schema.recurringDocuments.id, id));
  if (!row) return null;
  const { sevdeskRaw: _raw, ...vorlage } = row;
  /** Übernommen aus sevDesk: was der Nutzer prüfen muss; null bei eigenen Dauerbelegen */
  const sevdesk = row.sevdeskId ? { id: row.sevdeskId, hinweise: sevdeskHinweise(row) } : null;
  const belege = await db
    .select({
      id: schema.documents.id,
      documentDate: schema.documents.documentDate,
      recurringPeriod: schema.documents.recurringPeriod,
      status: schema.documents.status,
      gross: schema.documents.gross,
      cancelledOn: schema.documentCancellations.date,
    })
    .from(schema.documents)
    .leftJoin(schema.documentCancellations, eq(schema.documentCancellations.documentId, schema.documents.id))
    .where(eq(schema.documents.recurringDocumentId, id))
    .orderBy(desc(schema.documents.recurringPeriod));
  const termine = vorlage.status === "beendet" ? [] : vorschauTermine(vorlage, 3);
  return { vorlage, belege, termine, sevdesk };
}

/** Name des Dauerbelegs, aus dem ein Beleg stammt; für die Belegseite */
export async function dauerbelegName(id: string): Promise<string | null> {
  const [row] = await db.select({ name: schema.recurringDocuments.name }).from(schema.recurringDocuments).where(eq(schema.recurringDocuments.id, id));
  return row?.name ?? null;
}

export async function createDauerbeleg(actor: string, input: DauerbelegInput, file: DauerbelegFile): Promise<Dauerbeleg> {
  const row = values(input);
  const vorlage = await withActor(actor, async (tx) => {
    await checkSupplier(tx, row.supplierContactId);
    await pruefeVorlagenKonten(tx, row.amounts, []);
    await pruefeBelegKostenstellen(tx, row.amounts, []);
    const contract = await storeContract(tx, file);
    const [created] = await tx
      .insert(schema.recurringDocuments)
      .values({ ...row, ...contract, fileAt: new Date(), startDate: row.startDate === undefined ? row.nextDate : row.startDate })
      .returning();
    return created!;
  });
  deliverSoon();
  return vorlage;
}

export async function lockVorlage(tx: Tx, id: string): Promise<Dauerbeleg> {
  const [vorlage] = await tx.select().from(schema.recurringDocuments).where(eq(schema.recurringDocuments.id, id)).for("update");
  if (!vorlage) throw new DauerbelegError("Dauerbeleg nicht gefunden.");
  return vorlage;
}

/**
 * Wochen und Monate nur tauschen, solange es keinen Beleg gibt: Bei Wochen ist die Periode eines Belegs der Termin, bei
 * Monaten der Monatserste (dauerbelegPeriode). Ein Monatsbeleg träfe sonst auf einen Wochenbeleg am Monatsersten, und der
 * eindeutige Index ließe ihn ohne Fehler aus.
 */
async function checkUnitChange(tx: Tx, id: string, previous: Recurrence, next: Recurrence): Promise<void> {
  if ((recurrenceParts(previous).weeks === null) === (recurrenceParts(next).weeks === null)) return;
  const [used] = await tx.select({ id: schema.documents.id }).from(schema.documents).where(eq(schema.documents.recurringDocumentId, id)).limit(1);
  if (used)
    throw new DauerbelegError("Wochen und Monate lassen sich nicht mehr tauschen, sobald Belege angelegt sind. Beende den Dauerbeleg und lege einen neuen an.");
}

/**
 * Ändert die Vorlage, auf Wunsch mit neuem Vertrag. Das gilt nur für künftige Belege: Angelegte Belege tragen ihre
 * eigenen Felder und Beträge und behalten die Datei, die beim Anlegen hinterlegt war.
 */
export async function updateDauerbeleg(actor: string, id: string, input: DauerbelegInput, file: DauerbelegFile | null): Promise<Dauerbeleg> {
  const row = values(input);
  const anchorGesetzt = input.anchorDay !== undefined;
  const { updated, unused } = await withActor(actor, async (tx) => {
    const previous = await lockVorlage(tx, id);
    if (previous.status === "beendet")
      throw new DauerbelegError("Solange der Dauerbeleg beendet ist, lassen sich nur das Ende und die Datei ändern. Setze ihn fort, um ihn zu ändern.");
    // Paar-Regel gegen den wirksamen Beginn: `values` kennt nur die Eingabe, nicht den gespeicherten Vertragsbeginn (#3274)
    const startDate = row.startDate === undefined ? previous.startDate : row.startDate;
    const probleme = dauerbelegProbleme({ minTermEnd: previous.minTermEnd, ...row, startDate });
    if (probleme.length > 0) throw new DauerbelegError(probleme.join(" "));
    await checkSupplier(tx, row.supplierContactId, previous.supplierContactId);
    await pruefeVorlagenKonten(tx, row.amounts, previous.amounts);
    await pruefeBelegKostenstellen(tx, row.amounts, previous.amounts);
    await checkUnitChange(tx, id, previous.recurrence, row.recurrence);
    const contract = file ? await storeContract(tx, file) : {};
    // Ohne Ankertag in der Eingabe behält ein unveränderter Monatstermin den gespeicherten Ankertag, sonst würde aus dem
    // Monatsletzten nach einer Änderung am 28.02. der 28. Mit Feld gilt die Eingabe (#3390). Nur bei Monaten: Wochenläufe
    // schieben den Termin, nicht den Ankertag
    const keepAnchor = !anchorGesetzt && row.nextDate === previous.nextDate && recurrenceParts(previous.recurrence).weeks === null;
    const anchorDay = keepAnchor ? previous.anchorDay : row.anchorDay;
    const [saved] = await tx
      .update(schema.recurringDocuments)
      .set({ ...row, startDate, anchorDay, ...contract, ...neueDateiSeit(contract, previous), lastError: null })
      .where(eq(schema.recurringDocuments.id, id))
      .returning();
    const replaced = file && previous.sha256 && previous.sha256 !== saved!.sha256 ? await unusedFile(tx, previous.sha256) : null;
    return { updated: saved!, unused: replaced };
  });
  if (file) deliverSoon();
  if (unused) await removeFiles([unused]);
  return updated;
}

export const DAUERBELEG_AKTIONEN = ["pausieren", "fortsetzen", "beenden"] as const;
export type DauerbelegAktion = (typeof DAUERBELEG_AKTIONEN)[number];

/**
 * Pausieren hält die Vorlage an, Fortsetzen macht beim ersten Termin ab heute weiter: Termine, die in die Pause oder
 * zwischen Beenden und Fortsetzen fielen, legt Haben nicht an (etwa mietfreie Monate). Beenden stoppt die Vorlage, ohne
 * sie zu löschen; fortsetzen lässt sie sich danach wieder (#3111); angelegte Belege bleiben.
 */
export async function setDauerbelegStatus(actor: string, id: string, aktion: DauerbelegAktion, heute: string): Promise<Dauerbeleg> {
  return withActor(actor, async (tx) => {
    const vorlage = await lockVorlage(tx, id);
    const next = nextStatus(vorlage, aktion, heute);
    const [updated] = await tx
      .update(schema.recurringDocuments)
      .set({ ...next, updatedAt: new Date() })
      .where(eq(schema.recurringDocuments.id, id))
      .returning();
    return updated!;
  });
}

function nextStatus(vorlage: Dauerbeleg, aktion: DauerbelegAktion, heute: string): { status: DauerbelegStatus; nextDate?: string } {
  // Beenden ist nicht endgültig (#3111): Fortsetzen holt eine beendete Vorlage zurück, Pausieren und Beenden nicht
  if (vorlage.status === "beendet" && aktion !== "fortsetzen") throw new DauerbelegError("Der Dauerbeleg ist beendet.");
  if (aktion === "beenden") return { status: "beendet" };
  if (aktion === "pausieren") {
    if (vorlage.status !== "aktiv") throw new DauerbelegError("Der Dauerbeleg ist schon pausiert.");
    return { status: "pausiert" };
  }
  if (vorlage.status === "aktiv") throw new DauerbelegError("Der Dauerbeleg läuft schon.");
  if (!vorlage.sha256) throw new DauerbelegError("Lade zuerst den Vertrag oder die Dauerrechnung hoch.");
  // Eine aus sevDesk übernommene Vorlage hat die Prüfung des Formulars nicht durchlaufen; das Ende prüft der Status unten
  const problems = dauerbelegProbleme({ ...vorlage, endDate: null });
  if (problems.length > 0) throw new DauerbelegError(problems.join(" "));
  const nextDate = terminAbStichtag(vorlage, heute);
  // Fortsetzen hinter dem Ende beendete still: Das Ende ließe sich bei pausiert nur im Formular, bei beendet im Block ändern
  if (vorlage.endDate !== null && nextDate > vorlage.endDate)
    throw new DauerbelegError(
      "Der nächste Termin liegt nach „Endet nach dem“. Verschiebe zuerst das Ende (beim beendeten Dauerbeleg im Block „Ende verschieben“) und setze dann fort.",
    );
  return { status: "aktiv", nextDate };
}

/** Löschen nur, solange kein Beleg daraus entstanden ist; sonst beenden */
export async function deleteDauerbeleg(actor: string, id: string): Promise<void> {
  const unused = await withActor(actor, async (tx) => {
    const vorlage = await lockVorlage(tx, id);
    const [used] = await tx.select({ id: schema.documents.id }).from(schema.documents).where(eq(schema.documents.recurringDocumentId, id)).limit(1);
    if (used) throw new DauerbelegError("Aus dem Dauerbeleg sind schon Belege entstanden. Beende ihn stattdessen.");
    await tx.delete(schema.recurringDocuments).where(eq(schema.recurringDocuments.id, id));
    return vorlage.sha256 ? unusedFile(tx, vorlage.sha256) : null;
  });
  if (unused) await removeFiles([unused]);
}

/** Datei der Vorlage zum Herunterladen */
export async function dauerbelegFile(id: string) {
  const [row] = await db
    .select({
      sha256: schema.recurringDocuments.sha256,
      filename: schema.recurringDocuments.filename,
      mimeType: schema.recurringDocuments.mimeType,
    })
    .from(schema.recurringDocuments)
    .where(and(eq(schema.recurringDocuments.id, id)));
  return row?.sha256 && row.filename && row.mimeType ? { sha256: row.sha256, filename: row.filename, mimeType: row.mimeType } : null;
}

/**
 * Vorlage aus sevDesk (#472), angehalten oder beendet übernommen; ohne Datei, wenn sevDesk keine hat oder ihre Art nicht
 * passt. false, wenn die Vorlage schon übernommen ist: Änderungen des Nutzers bleiben, ein neuer Abruf überschreibt nichts.
 */
export async function importSevdeskDauerbeleg(
  actor: string,
  vorlage: SevDauerbeleg,
  raw: Record<string, unknown>,
  file: DauerbelegFile | null,
): Promise<boolean> {
  const contract = file && !documentFileProblem(file) ? file : null;
  return withActor(actor, async (tx) => {
    const [known] = await tx
      .select({ id: schema.recurringDocuments.id })
      .from(schema.recurringDocuments)
      .where(eq(schema.recurringDocuments.sevdeskId, vorlage.sevdeskId));
    if (known) return false;
    const [contact] = vorlage.supplierSevdeskId
      ? await tx
          .select({ id: schema.contacts.id, name: schema.contacts.name })
          .from(schema.contacts)
          .where(and(eq(schema.contacts.sevdeskId, vorlage.supplierSevdeskId), eq(schema.contacts.isSupplier, true)))
      : [];
    const stored = contract ? await storeContract(tx, contract) : {};
    const { supplierSevdeskId: _supplier, documentId: _document, amounts, category, ...felder } = vorlage;
    const [created] = await tx
      .insert(schema.recurringDocuments)
      .values({
        ...felder,
        // Jede Zeile eine Position mit der Kategorie aus sevDesk, wie das Formular sie speichert (#1975, #355)
        amounts: amounts.map((a) => ({ ...a, category, description: "", key: randomUUID() })),
        supplierContactId: contact?.id ?? null,
        ...stored,
        sevdeskRaw: raw,
        note: "Aus sevDesk übernommen.",
      })
      .onConflictDoNothing({ target: schema.recurringDocuments.sevdeskId })
      .returning({ id: schema.recurringDocuments.id });
    return Boolean(created);
  });
}

/** Hinweise zu einer aus sevDesk übernommenen Vorlage, aus der gespeicherten Antwort; leer bei eigenen Dauerbelegen */
export function sevdeskHinweise(vorlage: Pick<Dauerbeleg, "sevdeskRaw" | "sha256" | "createdAt">): string[] {
  const raw = vorlage.sevdeskRaw as { voucher?: SevVoucher; positions?: SevVoucherPos[] } | null;
  if (!raw?.voucher) return [];
  const heute = vorlage.createdAt.toISOString().slice(0, 10);
  const mapped = mapSevRecurringVoucher(raw.voucher, raw.positions ?? [], heute);
  if (!mapped.ok) return [mapped.grund];
  const hinweise = mapped.hinweise.filter((h) => !h.startsWith("In sevDesk ohne Datei"));
  if (!vorlage.sha256)
    hinweise.push(
      mapped.dauerbeleg.documentId
        ? "Die Datei aus sevDesk ließ sich nicht übernehmen (Art oder Größe); bitte hochladen."
        : "In sevDesk ohne Datei: Vor dem Fortsetzen den Vertrag oder die Dauerrechnung hochladen.",
    );
  return hinweise;
}
