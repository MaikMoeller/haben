import { latestImportFor, refreshImportRuns, runningUploadsFor } from "./umzug-lauf.ts";
import { readSevdeskExport, type SevExport } from "@haben/import";
import { and, eq, inArray } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import type { LexofficeImportProgress, SevdeskExportProgress } from "../../db/schema.ts";
import { isUniqueViolation, UserError } from "../../errors.ts";
import { sha256Of } from "../../storage.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { finish } from "./umzug-lauf.ts";
import { progressMessage } from "./umzug-gemeinsam.ts";
import { datevStackOverlap } from "./datev-abgleich.ts";
import { sevdeskExportNeedsFile } from "./sevdesk-export-abgleich.ts";
import { sevdeskApiYears, sevdeskExportErgaenzung, sevdeskExportHinweise } from "./sevdesk-export-ergaenzung.ts";
import { runSevdeskExportImport } from "./sevdesk-export-lauf.ts";

/*
 * Umzug aus sevDesk ohne API (#1105): Die Export-ZIP „Buchungsdaten & Belegbilder“ (Steuern › Mein Steuerberater) wird
 * hochgeladen, analysiert und auf Knopfdruck übernommen, nach dem Muster des Accountable-Umzugs. Den Inhalt liest
 * readSevdeskExport in @haben/import; den Lauf beschreibt sevdesk-export-lauf.ts.
 *
 * Analyse und Vorschau lesen nur: Was der Lauf anlegen wird, was schon im Archiv liegt (ZIP oder Stapel auf dem früheren
 * Weg über „Sonstiges“ und „DATEV-Buchungsstapel“) und welche Jahre schon Belege aus der API haben.
 */

export class SevdeskExportError extends UserError {}

/** Wie beim Archiv (MAX_ARCHIVE_SIZE): Größere Exporte teilt man in kürzere Zeiträume */
export const MAX_SEVDESK_EXPORT_SIZE = 100 * 1024 * 1024;

const SOURCE = "sevdesk-export" as const;

export interface StagedSevdeskExport {
  filename: string;
  bytes: Uint8Array;
  export: SevExport;
  analysis: SevdeskExportProgress;
}

// Nur im Speicher: Ein Upload legt nichts an, erst der Lauf. Ein neuer Upload ersetzt den vorigen.
let staged: StagedSevdeskExport | null = null;
export const stagedSevdeskExport = () => staged;

/** Läufe, die gerade im Prozess laufen; nach einem Neustart des Servers gelten sie als abgebrochen */
const running = runningUploadsFor("sevdesk-export");
const laufzustand = new Map<string, "abbrechbar" | "abgebrochen" | "abschluss">();

export { sevdeskApiYears } from "./sevdesk-export-ergaenzung.ts";

/**
 * Je Stapel: schon im Archiv, Zeitraum von einem anderen Stapel belegt, oder neu. Ein Nebenstapel ist nur neu, wenn
 * alle Stapel seines Zeitraums neu sind (wie im Lauf, sevdesk-export-lauf.ts).
 */
async function stackStates(exp: SevExport): Promise<SevdeskExportProgress["stacks"]> {
  const result: SevdeskExportProgress["stacks"] = [];
  const haupt = exp.stacks.filter((s) => s.nebenstapelVon === undefined);
  const reihenfolge = [...haupt, ...exp.stacks.filter((s) => s.nebenstapelVon !== undefined)];
  for (const { name, bytes, stack, nebenstapelVon } of reihenfolge) {
    const dates = stack.bookings.map((b) => b.date).sort();
    const from = dates[0] ?? stack.header.dateFrom ?? "";
    const to = dates.at(-1) ?? stack.header.dateTo ?? "";
    const [same] = await db
      .select({ id: schema.archiveFiles.id })
      .from(schema.archiveFiles)
      .where(eq(schema.archiveFiles.sha256, sha256Of(bytes)));
    if (same) {
      result.push({ name, from, to, state: "vorhanden" });
      continue;
    }
    const nichtNeu = nebenstapelVon === undefined ? undefined : result.slice(0, haupt.length).find((r) => r.state !== "neu");
    if (nichtNeu) {
      result.push({ name, from, to, state: "zeitraum", other: nichtNeu.other ?? nichtNeu.name.split("/").pop() });
      continue;
    }
    const [overlap] = await db
      .select({ filename: schema.archiveFiles.filename })
      .from(schema.archiveFiles)
      .where(datevStackOverlap(from, to, nebenstapelVon))
      .limit(1);
    result.push(overlap ? { name, from, to, state: "zeitraum", other: overlap.filename } : { name, from, to, state: "neu" });
  }
  return result;
}

/** Was der Upload enthält und was der Lauf damit macht; liest nur. */
async function analysisOf(bytes: Uint8Array, filename: string, exp: SevExport, nurStapel: boolean): Promise<SevdeskExportProgress> {
  const apiYears = await sevdeskApiYears();
  const [zip] = await db
    .select({ id: schema.archiveFiles.id })
    .from(schema.archiveFiles)
    .where(eq(schema.archiveFiles.sha256, sha256Of(bytes)));
  const v = exp.vouchers;
  const ergaenzung = nurStapel ? null : await sevdeskExportErgaenzung(db, exp, apiYears);
  return {
    filename,
    size: bytes.byteLength,
    // Kein Buchungsjahr: Jahre der Belege in der sevdesk-Exportdatei
    years: [...new Set(v.map((x) => Number(x.date.slice(0, 4))))].sort(),
    bookings: exp.stacks.reduce((sum, s) => sum + s.stack.bookings.length, 0),
    vouchers: v.length,
    withFile: v.filter((x) => x.guid !== null && exp.files.has(x.guid)).length,
    missingFile: v.filter((x) => x.guid !== null && sevdeskExportNeedsFile(x) && !exp.files.has(x.guid)).length,
    withoutImage: v.filter((x) => !sevdeskExportNeedsFile(x)).length,
    otherAccounts: v.filter((x) => x.accountKind === null).length,
    apiYears,
    // Kein Buchungsjahr: Jahre der Belege in der sevdesk-Exportdatei
    inApiYears: v.filter((x) => apiYears.includes(Number(x.date.slice(0, 4)))).length,
    zipArchived: Boolean(zip),
    stacks: await stackStates(exp),
    ...(ergaenzung ? { ergaenzteApiDateien: ergaenzung.bilder.length } : {}),
    ...sevdeskExportHinweise(exp.hints, ergaenzung?.hinweise ?? []),
  };
}

/**
 * Prüft den Upload und legt ihn zum Starten in den Speicher. Wirft SevdeskExportError mit dem Grund, wenn die Datei
 * nicht der Export von sevDesk ist; dann ist nichts angelegt.
 */
export async function analyseSevdeskExport(bytes: Uint8Array, filename: string, options: { nurStapel?: boolean } = {}): Promise<SevdeskExportProgress> {
  // Ein abgelehnter Upload darf den vorigen nicht startbar lassen: „Übernehmen“ nähme sonst die falsche Datei
  staged = null;
  if (bytes.byteLength === 0) throw new SevdeskExportError("Die Datei ist leer.");
  if (bytes.byteLength > MAX_SEVDESK_EXPORT_SIZE) throw new SevdeskExportError("Die Datei ist größer als 100 MB. Exportiere kürzere Zeiträume.");
  const { kontenrahmen } = await loadCompany();
  const result = readSevdeskExport(bytes, { kontenrahmen });
  if (!result.ok) throw new SevdeskExportError(result.reason);
  if (result.export.vouchers.length === 0 && result.export.stacks.every((s) => s.stack.bookings.length === 0)) {
    throw new SevdeskExportError("Der Export enthält keine Buchungen.");
  }
  const analysis = {
    ...(await analysisOf(bytes, filename, result.export, options.nurStapel ?? false)),
    ...(options.nurStapel ? { nurStapel: true } : {}),
    pruefsumme: sha256Of(bytes),
  };
  staged = { filename, bytes, export: result.export, analysis };
  return analysis;
}

export type SevdeskExportRun = typeof schema.lexofficeImports.$inferSelect & { sevdeskExport: SevdeskExportProgress | null };

const runOf = (row: typeof schema.lexofficeImports.$inferSelect): SevdeskExportRun => ({ ...row, sevdeskExport: row.progress.sevdeskExport ?? null });

/** Letzter Lauf mit der Export-ZIP; ein hängengebliebener (Server neu gestartet) gilt als abgebrochen. */
export async function latestSevdeskExportImport(): Promise<SevdeskExportRun | null> {
  const row = await latestImportFor("sevdesk-export");
  return row ? runOf(row) : null;
}

export async function sevdeskExportImportStatus(id: string): Promise<SevdeskExportRun | null> {
  const [row] = await db
    .select()
    .from(schema.lexofficeImports)
    .where(and(eq(schema.lexofficeImports.id, id), inArray(schema.lexofficeImports.source, [SOURCE])));
  return row ? runOf(row) : null;
}

/** Startet den Lauf für den hochgeladenen Export im Hintergrund; ein zweiter Lauf überspringt, was schon liegt. */
export async function startSevdeskExportImport(actor: string, options: { wait?: boolean; pruefsumme?: string } = {}): Promise<string> {
  const upload = staged;
  if (!upload) throw new SevdeskExportError("Zuerst den Export hochladen.");
  // Ein Upload oder Abruf in einem anderen Tab ersetzt die Vorschau; übernommen wird nur, was die Person gesehen hat
  if (options.pruefsumme && options.pruefsumme !== upload.analysis.pruefsumme)
    throw new SevdeskExportError("Die Vorschau ist nicht mehr aktuell: Inzwischen wurde ein anderer Export geprüft. Prüfe ihn noch einmal.");
  await refreshImportRuns();
  const progress: LexofficeImportProgress = {
    phase: "belege",
    contacts: 0,
    contactsLinked: 0,
    listed: upload.export.vouchers.length,
    imported: 0,
    skipped: 0,
    files: 0,
    failed: [],
    sevdeskExport: { ...upload.analysis },
  };
  const [row] = await withActor(actor, (tx) =>
    tx.insert(schema.lexofficeImports).values({ source: SOURCE, progress }).returning({ id: schema.lexofficeImports.id }),
  ).catch((error: unknown) => {
    if (isUniqueViolation(error, "lexoffice_imports_one_running")) throw new SevdeskExportError("Ein Abruf läuft bereits.");
    throw error;
  });
  const id = row!.id;
  running.add(id);
  laufzustand.set(id, "abbrechbar");
  const cancelled = () => laufzustand.get(id) === "abgebrochen";
  // Das fertige Ergebnis wird gemeinsam mit den Archivdaten gespeichert.
  const job = withActor(actor, async (tx) => {
    await runSevdeskExportImport(tx, actor, id, upload, progress, cancelled);
    if (cancelled()) throw new Error("Abgebrochen.");
    await finish(id, progress, "fertig", null, tx);
    if (cancelled()) throw new Error("Abgebrochen.");
    laufzustand.set(id, "abschluss");
  })
    .catch((error: unknown) => {
      // Datenbankänderungen im Lauf wurden zurückgerollt. Hinweise bleiben für die Diagnose sichtbar.
      progress.imported = 0;
      progress.skipped = 0;
      progress.files = 0;
      if (progress.sevdeskExport) {
        progress.sevdeskExport.ergaenzteApiDateien = 0;
        delete progress.sevdeskExport.archivedFileId;
        delete progress.sevdeskExport.stackFileIds;
        delete progress.sevdeskExport.note;
      }
      const stopped = cancelled();
      laufzustand.set(id, "abschluss");
      return finish(id, progress, stopped ? "abgebrochen" : "fehler", stopped ? "Abgebrochen." : progressMessage(error));
    })
    .catch((error: unknown) => console.error("sevDesk-Export: Abschluss nicht gespeichert", error))
    .finally(() => {
      running.delete(id);
      laufzustand.delete(id);
    });
  if (options.wait) await job;
  return id;
}

export function cancelSevdeskExportImport(id: string): boolean {
  const state = laufzustand.get(id);
  if (state === undefined || state === "abschluss") return false;
  laufzustand.set(id, "abgebrochen");
  return true;
}
