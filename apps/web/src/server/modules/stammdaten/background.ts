import { embedsInPdf, logoFormat, type Logo } from "@haben/dokumente";
import { isPdfError } from "@speicherstadt/pdf";
import { eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { mitPdf } from "../../pdf-leser.ts";
import { pruefeBriefpapierPdfBegrenzt } from "./briefpapier-pdf-prozess.ts";

/** Briefpapier hinter den Belegen; die Datei ist deshalb enger begrenzt als ein Anhang */

export class BackgroundError extends UserError {}

const BACKGROUND_DPI = 200;

export const MAX_BACKGROUND_BYTES = 2 * 1024 * 1024;

export type BackgroundFile = { data: Uint8Array; format: "png" | "jpg" | "pdf" };

export async function loadBackground(q: Db | Tx = db): Promise<BackgroundFile | undefined> {
  const table = schema.letterheadBackground;
  const [row] = await q.select({ background: table.background, format: table.format }).from(table);
  return row ? { data: new Uint8Array(row.background), format: row.format } : undefined;
}

export async function backgroundInfo(): Promise<{ format: "png" | "jpg" | "pdf"; sha256: string; createdAt: Date } | null> {
  const table = schema.letterheadBackground;
  const [row] = await db.select({ format: table.format, sha256: table.sha256, createdAt: table.createdAt }).from(table);
  return row ?? null;
}

const isPdf = (data: Uint8Array): boolean => data[0] === 0x25 && data[1] === 0x50 && data[2] === 0x44 && data[3] === 0x46;

/** Erste Seite für Vorschau oder bestätigten Rückfall: über den gemeinsamen, begrenzten MuPDF-Leser mit 200 dpi. */
async function firstPageImage(pdf: Uint8Array): Promise<Uint8Array> {
  try {
    const image = await mitPdf(pdf, 30_000, (reader, source, signal) => reader.pageImage(source, 1, { dpi: BACKGROUND_DPI, format: "png", signal }));
    return image.bytes;
  } catch (error) {
    if (isPdfError(error) && error.code === "too-large")
      throw new BackgroundError(`Die PDF-Seite ist für ${BACKGROUND_DPI} dpi zu groß. Bitte ein kleineres Seitenformat wählen.`);
    if (isPdfError(error) && error.code === "busy") throw new BackgroundError("Der PDF-Leser ist ausgelastet. Bitte später erneut versuchen.");
    throw new BackgroundError("Das PDF lässt sich nicht lesen. Bitte als PNG oder JPEG hochladen.");
  }
}

export async function backgroundPreview(): Promise<Logo | undefined> {
  const saved = await loadBackground();
  if (!saved) return undefined;
  return saved.format === "pdf" ? { data: await firstPageImage(saved.data), format: "png" } : { data: saved.data, format: saved.format };
}

export async function inspectBackgroundUpload(upload: Uint8Array): Promise<{ fallbackReasons: string[]; fallbackImage?: string }> {
  pruefeUploadgroesse(upload);
  if (!isPdf(upload)) {
    const format = logoFormat(upload);
    if (!format) throw new BackgroundError("Als Briefpapier gehen PNG, JPEG und PDF.");
    return { fallbackReasons: [] };
  }
  const pruefung = await pruefeBriefpapierPdfBegrenzt(upload);
  if (pruefung.geeignet) return { fallbackReasons: [] };
  // Ein PDF, das sich nicht in das bisherige Bildformat umwandeln lässt, kann nicht bestätigt gespeichert werden.
  const image = await firstPageImage(upload);
  if (image.length > MAX_BACKGROUND_BYTES)
    throw new BackgroundError("Das Briefpapier darf höchstens 2 MB groß sein. Als Bild wird dieses PDF größer; bitte ein kleineres hochladen.");
  return { fallbackReasons: pruefung.gruende, fallbackImage: Buffer.from(image).toString("base64") };
}

export async function saveBackground(actor: string, upload: Uint8Array, fallbackConfirmed = false): Promise<void> {
  if (upload.length === 0) throw new BackgroundError("Die Datei ist leer.");
  if (upload.length > MAX_BACKGROUND_BYTES) throw new BackgroundError("Das Briefpapier darf höchstens 2 MB groß sein.");
  if (isPdf(upload)) {
    const pruefung = await pruefeBriefpapierPdfBegrenzt(upload);
    if (pruefung.geeignet) {
      await withActor(actor, (tx) => putBackground(tx, upload, true));
      return;
    }
    if (!fallbackConfirmed) throw new BackgroundError("Das PDF ist nicht geeignet. Bitte zuerst die Einschränkungen bestätigen.");
  }
  const data = isPdf(upload) ? await firstPageImage(upload) : upload;
  if (data.length > MAX_BACKGROUND_BYTES)
    throw new BackgroundError("Das Briefpapier darf höchstens 2 MB groß sein. Als Bild wird dieses PDF größer; bitte ein kleineres hochladen.");
  await withActor(actor, (tx) => putBackground(tx, data));
}

/** Briefpapier in der Transaktion des Aufrufers; ältere Bestände bleiben PNG oder JPEG. */
export async function putBackground(tx: Tx, data: Uint8Array, pdf = false): Promise<void> {
  if (data.length === 0) throw new BackgroundError("Die Datei ist leer.");
  if (data.length > MAX_BACKGROUND_BYTES) throw new BackgroundError("Das Briefpapier darf höchstens 2 MB groß sein.");
  pdf = pdf || isPdf(data);
  if (pdf) {
    const pruefung = await pruefeBriefpapierPdfBegrenzt(data);
    if (!pruefung.geeignet) throw new BackgroundError(`Das PDF-Briefpapier ist nicht geeignet: ${pruefung.gruende.join(" ")}`);
  }
  const format = logoFormat(data);
  if (!pdf && !format) throw new BackgroundError("Als Briefpapier gehen PNG, JPEG und PDF.");
  if (!pdf && !embedsInPdf({ data, format: format! }))
    throw new BackgroundError("Das Bild lässt sich nicht in ein PDF einbetten. Die Datei ist beschädigt oder im Farbraum CMYK; bitte als RGB speichern.");
  const savedFormat: "png" | "jpg" | "pdf" = pdf ? "pdf" : format!;
  const values = {
    background: Buffer.from(data),
    format: savedFormat,
    sha256: createHash("sha256").update(data).digest("hex"),
    createdAt: new Date(),
  };
  await tx
    .insert(schema.letterheadBackground)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: schema.letterheadBackground.id, set: values });
}

function pruefeUploadgroesse(upload: Uint8Array): void {
  if (upload.length === 0) throw new BackgroundError("Die Datei ist leer.");
  if (upload.length > MAX_BACKGROUND_BYTES) throw new BackgroundError("Das Briefpapier darf höchstens 2 MB groß sein.");
}

export async function removeBackground(actor: string): Promise<void> {
  await withActor(actor, (tx) => tx.delete(schema.letterheadBackground).where(eq(schema.letterheadBackground.id, 1)));
}
