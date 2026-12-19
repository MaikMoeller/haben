import { type EntpackBudget, EntpackGrenzeError, unzipBegrenzt } from "@haben/import/entpack-grenze";
import { and, eq, sql } from "drizzle-orm";
import { unzipSync } from "fflate";
import { z } from "zod";
import { jahreAufzaehlung } from "../../../lib/jahre.ts";
import { db, schema } from "../../db/index.ts";
import { addArchiveFile, ArchiveError, type ArchiveUploadResult } from "./archive.ts";

/*
 * DATEV-Buchungsstapel aus FastBill (#2027): Das Browser-Skript public/fastbill-datev.js holt je Jahr den Export „Buchungen
 * im DATEV-Format“, den FastBill nur im angemeldeten Browser erzeugt, und packt die Stapel mit einem Manifest in eine ZIP.
 * Haben setzt beim Kopieren die Jahre ein, die noch fehlen. Die ZIP geht durch den normalen Upload in Schritt 4, der sie am
 * Manifest erkennt und die Stapel darin wie einzeln hochgeladene ablegt.
 */

/** Format des ZIPs aus dem Browser-Skript public/fastbill-datev.js */
export const FASTBILL_DATEV_FORMAT = "haben-fastbill-datev";

/**
 * Stammt die Datei aus dem Skript? Nur dann übernimmt uploadFastbillDatev sie; jede andere ZIP, etwa ein Export als
 * „Sonstiges“, geht wie bisher unverändert ins Archiv. Entpackt wird dafür nur manifest.json.
 */
export function isFastbillDatevZip(bytes: Uint8Array): boolean {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) return false;
  try {
    const manifest = unzipSync(bytes, { filter: (file) => file.name === "manifest.json" && file.originalSize < 1024 * 1024 })["manifest.json"];
    return manifest !== undefined && (JSON.parse(new TextDecoder().decode(manifest)) as { format?: unknown }).format === FASTBILL_DATEV_FORMAT;
  } catch {
    return false;
  }
}

/**
 * Jahre für das Skript: jedes Jahr, aus dem der Abruf Rechnungen, Ausgaben oder Einnahmen aus FastBill hat, ohne die Jahre,
 * für die schon ein Buchungsstapel im Archiv liegt. Nicht jedes Jahr vom ersten bis heute: Ein Jahr ohne Buchungen bekäme
 * nie einen Stapel und bliebe sonst für immer offen. Leer, solange nichts aus FastBill da ist.
 */
export async function fastbillDatevYears(): Promise<number[]> {
  // Kalenderjahr: Jahre im fremden System (SQL)
  const year = (column: typeof schema.lexofficeVouchers.date | typeof schema.fastbillReceipts.date) => sql<number>`extract(year from ${column})::int`;
  const [vouchers, receipts, stacks] = await Promise.all([
    db
      .selectDistinct({ year: year(schema.lexofficeVouchers.date) })
      .from(schema.lexofficeVouchers)
      .where(eq(schema.lexofficeVouchers.source, "fastbill")),
    // Ausgaben und Einnahmen, die noch auf ihren Beleg warten, stehen erst nach dem nächsten Abruf im Archiv
    db.selectDistinct({ year: year(schema.fastbillReceipts.date) }).from(schema.fastbillReceipts),
    db
      .selectDistinct({ year: schema.archiveFiles.year })
      .from(schema.archiveFiles)
      // Ein Nebenstapel aus dem sevDesk-Export eines anderen Jahres ist nicht der Stapel dieses Jahres
      .where(and(eq(schema.archiveFiles.kind, "datev"), sql`not coalesce(${schema.archiveFiles.meta} ? 'nebenstapelVon', false)`)),
  ]);
  const archived = new Set(stacks.map((s) => s.year));
  const years = new Set([...vouchers, ...receipts].map((r) => r.year).filter((y) => typeof y === "number" && !archived.has(y)));
  return [...years].sort((a, b) => a - b);
}

const manifestSchema = z.object({
  format: z.literal(FASTBILL_DATEV_FORMAT),
  version: z.literal(1),
  jahre: z.array(
    z.object({
      jahr: z.number().int(),
      datei: z.string().optional(),
      buchungen: z.number().int().optional(),
      fehler: z.string().optional(),
    }),
  ),
});

export interface FastbillDatevUpload {
  /** abgelegte Stapel mit Jahr, Zahl der Buchungen und den Hinweisen beim Lesen */
  archived: { filename: string; year: number; bookings: number; warnings: string[] }[];
  /** Stapel, die Haben nicht ablegen konnte, mit Grund, etwa ein schon übernommener Zeitraum */
  rejected: string[];
  /** Jahre, für die FastBill einen Stapel ohne Buchungen lieferte */
  empty: number[];
  /** Jahre, für die das Skript von FastBill keine Datei bekam, mit FastBills Meldung */
  failed: { year: number; error: string }[];
}

/** Liest das Manifest; wirft, wenn die ZIP nicht aus dem Skript stammt */
function readManifest(zip: Uint8Array, budget?: EntpackBudget): { manifest: z.infer<typeof manifestSchema>; entries: Record<string, Uint8Array> } {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipBegrenzt(zip, budget);
  } catch (error) {
    if (error instanceof EntpackGrenzeError) throw new ArchiveError(error.message);
    throw new ArchiveError("Die Datei ist kein lesbares ZIP.");
  }
  let raw: unknown = null;
  try {
    raw = entries["manifest.json"] ? JSON.parse(new TextDecoder().decode(entries["manifest.json"])) : null;
  } catch {
    raw = null;
  }
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) throw new ArchiveError("Das ZIP stammt nicht aus dem Skript für den DATEV-Export aus FastBill (manifest.json fehlt oder passt nicht).");
  return { manifest: parsed.data, entries };
}

/**
 * Übernimmt eine ZIP aus dem Browser-Skript: Jeder Stapel, den das Manifest nennt, geht durch addArchiveFile wie ein einzeln
 * hochgeladener, mit Jahr aus dem Kopf und der Prüfung auf schon übernommene Zeiträume. Ein abgelehnter Stapel hält die
 * übrigen nicht auf.
 */
export async function uploadFastbillDatev(actor: string, zip: Uint8Array, budget?: EntpackBudget): Promise<FastbillDatevUpload> {
  const { manifest, entries } = readManifest(zip, budget);
  const result: FastbillDatevUpload = { archived: [], rejected: [], empty: [], failed: [] };
  for (const entry of manifest.jahre) {
    if (entry.fehler !== undefined) {
      result.failed.push({ year: entry.jahr, error: entry.fehler });
      continue;
    }
    if (!entry.datei) {
      result.empty.push(entry.jahr);
      continue;
    }
    // Nur eigene Einträge: Ein Name wie „constructor“ träfe sonst eine Eigenschaft jedes Objekts
    const bytes = Object.hasOwn(entries, entry.datei) ? entries[entry.datei] : undefined;
    if (!bytes) {
      result.rejected.push(`${entry.datei}: fehlt im ZIP.`);
      continue;
    }
    try {
      const stored = await addArchiveFile(actor, { bytes, filename: entry.datei, kind: "datev", year: null, note: "FastBill, Skript für den DATEV-Export" });
      result.archived.push({ filename: entry.datei, year: stored.year, bookings: stored.bookings, warnings: stored.warnings });
    } catch (error) {
      if (!(error instanceof ArchiveError)) throw error;
      result.rejected.push(error.message);
    }
  }
  return result;
}

/** Die Übernahme als Rückmeldung von „Ins Archiv legen“: je Stapel eine Zeile, dazu leere und gescheiterte Jahre */
export function fastbillDatevResults(zipName: string, result: FastbillDatevUpload): ArchiveUploadResult[] {
  return [
    ...result.archived.map(({ filename, bookings, warnings }) => ({ filename, bookings, warnings })),
    ...result.rejected.map((error) => ({ filename: zipName, error })),
    ...(result.empty.length ? [{ filename: zipName, notice: `${zipName}: ohne Buchungen in FastBill: ${jahreAufzaehlung(result.empty)}.` }] : []),
    ...result.failed.map(({ year, error }) => ({
      filename: zipName,
      error: `${zipName}: ${year}: ${error}. Kopiere das Skript neu, es holt dann nur die fehlenden Jahre.`,
    })),
  ];
}
