import {
  PapierkramExportError,
  papierkramExportSummary,
  papierkramExportYear,
  readPapierkramExport,
  papierkramContactNameKey,
  type PapierkramExportContact,
  type PapierkramExportPreview,
  type PapierkramExportVoucher,
} from "@haben/import";
import { and, eq, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import type { LexofficeImportProgress, PapierkramExportProgress } from "../../db/schema.ts";
import { isUniqueViolation, UserError } from "../../errors.ts";
import { sha256Of } from "../../storage.ts";
import { telefonProblem } from "@haben/core";
import { insertContact, type ContactInput } from "../stammdaten/index.ts";
import { addArchiveFile, MAX_ARCHIVE_SIZE } from "./archive.ts";
import { attachVoucherFiles, storeLegacyVoucher, type LegacyKnownPayment, type LegacyOriginalFile } from "./legacy-store.ts";
import { importArticles, importBankTransactions, importDunnings, importOrders, importTimes } from "./papierkram-export-daten.ts";
import { importCrossYearPayments, insertPapierkramPayments, orphanWarningCount, warningsAfterCrossYear } from "./papierkram-export-zahlungen.ts";
import { finish, latestImportFor, refreshImportRuns, runningUploadsFor } from "./umzug-lauf.ts";
import { progressMessage } from "./umzug-gemeinsam.ts";

export const MAX_PAPIERKRAM_EXPORT_SIZE = 100 * 1024 * 1024;
const SOURCE = "papierkram-export" as const;
const running = runningUploadsFor(SOURCE);

export class PapierkramExportImportError extends UserError {}

export function previewPapierkramExport(bytes: Uint8Array): PapierkramExportPreview {
  try {
    return readPapierkramExport(bytes);
  } catch (error) {
    if (error instanceof PapierkramExportError) throw new PapierkramExportImportError(error.message);
    throw error;
  }
}

export function pkSummary(preview: PapierkramExportPreview) {
  return papierkramExportSummary(preview);
}

export const latestPapierkramExportImport = () => latestImportFor(SOURCE);

function analysisOf(filename: string, size: number, preview: PapierkramExportPreview): PapierkramExportProgress {
  return { filename, size, ...papierkramExportSummary(preview) };
}

/**
 * Importiert Kontakte, Zeiteinträge, Artikel, Rechnungen, Belege, Zahlungseingänge, Angebote, Lieferscheine,
 * Mahnungen und Kontoumsätze (Archiv) aus dem Jahres-ZIP.
 */
export async function startPapierkramExportImport(actor: string, bytes: Uint8Array, filename: string) {
  if (bytes.byteLength === 0) throw new PapierkramExportImportError("Die Datei ist leer.");
  if (bytes.byteLength > MAX_PAPIERKRAM_EXPORT_SIZE) throw new PapierkramExportImportError("Die Datei ist größer als 100 MB.");
  if ((await latestPapierkramExportImport())?.status === "laeuft") {
    throw new PapierkramExportImportError("Ein Papierkram-Export-Import läuft bereits.");
  }
  await refreshImportRuns();
  const preview = previewPapierkramExport(bytes);
  const analysis = analysisOf(filename.slice(0, 200), bytes.byteLength, preview);
  const progress: LexofficeImportProgress = {
    phase: "kontakte",
    contacts: 0,
    contactsLinked: 0,
    listed: preview.vouchers.length,
    imported: 0,
    skipped: 0,
    files: 0,
    failed: [],
    ignored: { drafts: preview.draftsSkipped },
    papierkramExport: analysis,
  };
  const [run] = await withActor(actor, (tx) =>
    tx.insert(schema.lexofficeImports).values({ source: SOURCE, progress }).returning({ id: schema.lexofficeImports.id }),
  ).catch((error: unknown) => {
    if (isUniqueViolation(error, "lexoffice_imports_one_running")) throw new PapierkramExportImportError("Ein Abruf läuft bereits.");
    throw error;
  });
  const importId = run!.id;
  running.add(importId);
  try {
    await archiveOriginal(actor, bytes, filename, preview);
    const contactIds = await importContacts(actor, importId, preview.contacts, progress);
    await importTimes(actor, importId, preview.times, contactIds, progress);
    await importArticles(actor, importId, preview.articles, progress);
    progress.phase = "belege";
    await db.update(schema.lexofficeImports).set({ progress, updatedAt: new Date() }).where(eq(schema.lexofficeImports.id, importId));
    for (const item of preview.vouchers) {
      try {
        const result = await importVoucher(actor, importId, item, contactIds);
        if (result.created) progress.imported += 1;
        else progress.skipped += 1;
        progress.files += result.files;
      } catch (error) {
        progress.failed.push({
          lexofficeId: item.voucher.lexofficeId,
          number: item.voucher.number,
          message: progressMessage(error),
        });
      }
      if ((progress.imported + progress.skipped + progress.failed.length) % 20 === 0) {
        await db.update(schema.lexofficeImports).set({ progress, updatedAt: new Date() }).where(eq(schema.lexofficeImports.id, importId));
      }
    }
    await importOrders(actor, importId, preview.orders, contactIds, progress);
    await importDunnings(actor, importId, preview.dunnings, contactIds, progress);
    await importBankTransactions(actor, importId, preview.bankTransactions, progress);
    const crossYear = await importCrossYearPayments(actor, importId, preview.paymentRows, preview.vouchers);
    if (progress.papierkramExport && (crossYear.attached > 0 || crossYear.unmatched !== orphanWarningCount(preview.warnings))) {
      progress.papierkramExport = {
        ...progress.papierkramExport,
        warnings: warningsAfterCrossYear(preview.warnings, crossYear.unmatched),
      };
    }
    progress.phase = "fertig";
    await finish(importId, progress, "fertig", null);
    const summary = pkSummary(preview);
    return {
      id: importId,
      ...summary,
      warnings: progress.papierkramExport?.warnings ?? summary.warnings,
      imported: progress.imported,
      skipped: progress.skipped,
      files: progress.files,
    };
  } catch (error) {
    const message = progressMessage(error);
    await finish(importId, progress, "fehler", message);
    throw error instanceof PapierkramExportImportError ? error : new PapierkramExportImportError(message);
  } finally {
    running.delete(importId);
  }
}

async function archiveOriginal(actor: string, bytes: Uint8Array, filename: string, preview: PapierkramExportPreview) {
  const sha256 = sha256Of(bytes);
  const [existing] = await db.select({ id: schema.archiveFiles.id }).from(schema.archiveFiles).where(eq(schema.archiveFiles.sha256, sha256));
  if (existing) return existing.id;
  const year = papierkramExportYear(preview) ?? guessYear(filename);
  const added = await addArchiveFile(
    actor,
    { bytes, filename: filename.slice(0, 200), kind: "sonstiges", year, note: "Papierkram-Jahres-Export" },
    MAX_ARCHIVE_SIZE,
  );
  return added.id;
}

function guessYear(filename: string): number | null {
  const match = /(20\d{2})/.exec(filename);
  return match ? Number(match[1]) : null;
}

async function importContacts(
  actor: string,
  importId: string,
  contacts: PapierkramExportContact[],
  progress: LexofficeImportProgress,
): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  // Trägt ein Name nach dem Zusammenlegen noch mehrere Kontakte, sind es verschiedene: Dann zählt die Nummer, der Name
  // nur für eine Zeile ohne Nummer und nur unter Kontakten ohne Nummer (#3024)
  const names = contacts.map((contact) => papierkramContactNameKey(contact.name));
  const repeated = new Set(names.filter((name, index) => names.indexOf(name) !== index));
  await withActor(actor, async (tx) => {
    for (const contact of contacts) {
      if (!contact.name) continue;
      const existing = await findContact(tx, contact, repeated.has(papierkramContactNameKey(contact.name)) ? "ohne-nummer" : "jeder");
      if (existing) {
        progress.contactsLinked += 1;
        remember(ids, contact, existing);
        continue;
      }
      try {
        const created = await insertContact(tx, contactInputOf(contact), { vergeben: false });
        progress.contacts += 1;
        remember(ids, contact, created.id);
      } catch (error) {
        // Ungültige Stammdaten einer Zeile sollen den Rest nicht stoppen; Verknüpfung läuft über den Namen.
        const number = contact.kundennummer || contact.lieferantennummer || contact.name;
        progress.failed.push({ lexofficeId: `contact/${number}`, number, message: progressMessage(error) });
      }
    }
  });
  await db.update(schema.lexofficeImports).set({ progress, updatedAt: new Date() }).where(eq(schema.lexofficeImports.id, importId));
  return ids;
}

/**
 * Rechnungen, Angebote, Lieferscheine und Mahnungen nennen die Kundennummer; eine gleichlautende Lieferantennummer
 * gehört einem anderen Kontakt. Bei gleichnamigen Kontakten gilt der Name für den ersten Kunden der Datei, für Belege
 * (`name:lieferant:`) für den ersten Lieferanten.
 */
function remember(ids: Map<string, string>, contact: PapierkramExportContact, id: string) {
  if (contact.kundennummer) ids.set(contact.kundennummer, id);
  const name = contact.name.toLowerCase();
  const first = (key: string) => !ids.has(key) && ids.set(key, id);
  if (contact.art !== "kunde" && contact.art !== "unbekannt") first(`name:lieferant:${name}`);
  if (contact.art === "lieferant") first(`name:${name}`);
  else if (first(`name:kunde:${name}`)) ids.set(`name:${name}`, id);
}

function contactInputOf(contact: PapierkramExportContact): ContactInput {
  const isCustomer = contact.art === "kunde" || contact.art === "beide" || contact.art === "unbekannt";
  const isSupplier = contact.art === "lieferant" || contact.art === "beide";
  return {
    name: contact.name,
    kundennummer: contact.kundennummer,
    lieferantennummer: contact.lieferantennummer,
    adresszusatz: "",
    strasse: contact.strasse,
    plz: contact.plz,
    ort: contact.ort,
    land: contact.land || "DE",
    email: contact.email && looksEmail(contact.email) ? contact.email : "",
    telefon: contact.telefon && !telefonProblem(contact.telefon) ? contact.telefon : "",
    ...storedIdentity(contact),
    leitwegId: "",
    unsereLieferantennummer: "",
    defaultFormat: null,
    language: "de",
    isCustomer: isCustomer || !isSupplier,
    isSupplier,
  };
}

/** USt-IdNr. und IBAN, wie sie am Kontakt stehen: Was nicht wie eine aussieht (etwa eine Steuernummer), bleibt leer */
function storedIdentity(contact: Partial<Pick<PapierkramExportContact, "ustId" | "iban">>) {
  return {
    ustId: contact.ustId && /^[A-Z]{2}[0-9A-Z+*.]{2,12}$/.test(contact.ustId) ? contact.ustId : "",
    iban: contact.iban && /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(contact.iban) ? contact.iban : "",
  };
}

function looksEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

/**
 * Treffer über die Nummer in ihrer Rolle, sonst über den Namen: eindeutig unter allen Kontakten (`jeder`) oder, für
 * einen Namen mit mehreren Kontakten in der Datei, nur für eine Zeile ohne Nummer und nur der Kontakt ohne Nummer mit
 * genau ihrer USt-IdNr. und IBAN (`ohne-nummer`). Den legt der erste Lauf an, jeder weitere findet ihn wieder.
 */
async function findContact(
  tx: Tx,
  contact: Pick<PapierkramExportContact, "name" | "kundennummer" | "lieferantennummer"> & Partial<Pick<PapierkramExportContact, "ustId" | "iban">>,
  byName: "jeder" | "ohne-nummer",
): Promise<string | null> {
  const numbers = [
    [schema.contacts.kundennummer, contact.kundennummer],
    [schema.contacts.lieferantennummer, contact.lieferantennummer],
  ] as const;
  for (const [column, nummer] of numbers) {
    if (!nummer) continue;
    const [byNumber] = await tx.select({ id: schema.contacts.id }).from(schema.contacts).where(eq(column, nummer)).limit(1);
    if (byNumber) return byNumber.id;
  }
  const sameName = sql`lower(btrim(${schema.contacts.name})) = lower(btrim(${contact.name}))`;
  if (byName === "jeder") {
    const matches = await tx.select({ id: schema.contacts.id }).from(schema.contacts).where(sameName).limit(2);
    return matches.length === 1 ? matches[0]!.id : null;
  }
  if (contact.kundennummer || contact.lieferantennummer) return null;
  const { ustId, iban } = storedIdentity(contact);
  const [numberless] = await tx
    .select({ id: schema.contacts.id })
    .from(schema.contacts)
    .where(
      and(
        sameName,
        sql`coalesce(${schema.contacts.kundennummer}, '') = '' and coalesce(${schema.contacts.lieferantennummer}, '') = ''`,
        sql`coalesce(${schema.contacts.ustId}, '') = ${ustId} and coalesce(${schema.contacts.iban}, '') = ${iban}`,
      ),
    )
    .orderBy(schema.contacts.createdAt, schema.contacts.id)
    .limit(1);
  return numberless?.id ?? null;
}

async function importVoucher(
  actor: string,
  importId: string,
  item: PapierkramExportVoucher,
  contactIds: Map<string, string>,
): Promise<{ created: boolean; files: number }> {
  return withActor(actor, async (tx) => {
    const contactId =
      (item.voucher.contactLexofficeId && contactIds.get(item.voucher.contactLexofficeId)) ||
      contactIds.get(`name:${item.kind === "expense" ? "lieferant" : "kunde"}:${item.voucher.contactName.toLowerCase()}`) ||
      contactIds.get(`name:${item.voucher.contactName.toLowerCase()}`) ||
      (await findContact(tx, { name: item.voucher.contactName, kundennummer: item.voucher.contactLexofficeId ?? "", lieferantennummer: "" }, "jeder"));
    const files: LegacyOriginalFile[] = item.files.map((file) => ({
      role: file.role,
      sourceFileId: null,
      filename: file.filename,
      mimeType: "application/pdf",
      bytes: file.bytes,
    }));
    const payments: LegacyKnownPayment[] = item.payment.items.map((payment, index) => ({
      externalId: `${item.voucher.lexofficeId}/payment/${payment.date}/${payment.amount}/${index}`,
      date: payment.date,
      amount: payment.amount,
      accountName: payment.account ?? null,
      evidence: { source: SOURCE, type: payment.type },
    }));
    const stored = await storeLegacyVoucher(
      tx,
      {
        lexofficeId: item.voucher.lexofficeId,
        source: SOURCE,
        importId,
        type: item.voucher.type,
        direction: item.voucher.direction,
        number: item.voucher.number,
        date: item.voucher.date,
        dueDate: item.voucher.dueDate,
        serviceFrom: item.voucher.serviceFrom,
        serviceTo: item.voucher.serviceTo,
        status: item.voucher.status,
        contactId,
        contactName: item.voucher.contactName,
        currency: item.voucher.currency,
        net: item.voucher.net,
        tax: item.voucher.tax,
        gross: item.voucher.gross,
        taxes: item.voucher.taxes,
        categories: item.voucher.categories.map((category) => ({ ...category, name: "" })),
        payment: item.payment,
        remark: item.voucher.remark,
        raw: item.raw,
      },
      files,
      payments,
    );
    if (stored) return { created: true, files: stored.files };

    // Zweiter Lauf: Beleg schon da — fehlende PDFs und Zahlungszeilen nachziehen (wie sevDesk-Export)
    const [existing] = await tx
      .select({ id: schema.lexofficeVouchers.id })
      .from(schema.lexofficeVouchers)
      .where(eq(schema.lexofficeVouchers.lexofficeId, item.voucher.lexofficeId));
    if (!existing) return { created: false, files: 0 };
    const angehaengt = await attachVoucherFiles(tx, existing.id, files);
    await insertPapierkramPayments(tx, existing.id, importId, payments);
    return { created: false, files: angehaengt };
  });
}
