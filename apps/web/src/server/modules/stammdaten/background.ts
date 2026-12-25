import { OHNE_BRIEFPAPIER } from "@haben/core";
import { embedsInPdf, logoFormat, type Logo } from "@haben/dokumente";
import { isPdfError } from "@speicherstadt/pdf";
import { eq, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { mitPdf } from "../../pdf-leser.ts";
import { genauesProfil, profilBedingung, profilZumSchreiben } from "./markenprofil-zeile.ts";
import { pruefeBriefpapierPdfBegrenzt } from "./briefpapier-pdf-prozess.ts";

/** Briefpapier hinter den Belegen, je Markenprofil (#245); die Datei ist deshalb enger begrenzt als ein Anhang */

export class BackgroundError extends UserError {}

const BACKGROUND_DPI = 200;

export const MAX_BACKGROUND_BYTES = 2 * 1024 * 1024;

const profiles = schema.letterheadProfiles;

export type BackgroundFile = { data: Uint8Array; format: "png" | "jpg" | "pdf" };

export async function loadBackground(q: Db | Tx = db, profil?: string | null): Promise<BackgroundFile | undefined> {
  const [row] = await q.select({ background: profiles.background, format: profiles.backgroundFormat }).from(profiles).where(profilBedingung(profil));
  return row?.background && row.format ? { data: new Uint8Array(row.background), format: row.format } : undefined;
}

/** Format und Prüfsumme des Briefpapiers eines Profils (#245); ohne Angabe das des Standardprofils */
export async function backgroundInfo(profil?: string | null): Promise<{ format: "png" | "jpg" | "pdf"; sha256: string } | null> {
  const [row] = await db.select({ format: profiles.backgroundFormat, sha256: profiles.backgroundSha256 }).from(profiles).where(profilBedingung(profil));
  return row?.format && row.sha256 ? { format: row.format, sha256: row.sha256 } : null;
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

export async function backgroundPreview(profil?: string | null): Promise<Logo | undefined> {
  const saved = await loadBackground(db, profil);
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

export async function saveBackground(actor: string, upload: Uint8Array, fallbackConfirmed = false, profil?: string | null): Promise<void> {
  if (upload.length === 0) throw new BackgroundError("Die Datei ist leer.");
  if (upload.length > MAX_BACKGROUND_BYTES) throw new BackgroundError("Das Briefpapier darf höchstens 2 MB groß sein.");
  if (isPdf(upload)) {
    const pruefung = await pruefeBriefpapierPdfBegrenzt(upload);
    if (pruefung.geeignet) {
      await withActor(actor, (tx) => putBackground(tx, upload, true, profil));
      return;
    }
    if (!fallbackConfirmed) throw new BackgroundError("Das PDF ist nicht geeignet. Bitte zuerst die Einschränkungen bestätigen.");
  }
  const data = isPdf(upload) ? await firstPageImage(upload) : upload;
  if (data.length > MAX_BACKGROUND_BYTES)
    throw new BackgroundError("Das Briefpapier darf höchstens 2 MB groß sein. Als Bild wird dieses PDF größer; bitte ein kleineres hochladen.");
  await withActor(actor, (tx) => putBackground(tx, data, false, profil));
}

/** Briefpapier in der Transaktion des Aufrufers; ältere Bestände bleiben PNG oder JPEG. */
export async function putBackground(tx: Tx, data: Uint8Array, pdf = false, profil?: string | null): Promise<void> {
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
  const id = await profilZumSchreiben(tx, profil);
  await tx
    .update(profiles)
    .set({
      background: Buffer.from(data),
      backgroundFormat: savedFormat,
      backgroundSha256: createHash("sha256").update(data).digest("hex"),
      updatedAt: new Date(),
    })
    .where(eq(profiles.id, id));
}

function pruefeUploadgroesse(upload: Uint8Array): void {
  if (upload.length === 0) throw new BackgroundError("Die Datei ist leer.");
  if (upload.length > MAX_BACKGROUND_BYTES) throw new BackgroundError("Das Briefpapier darf höchstens 2 MB groß sein.");
}

/** Entfernt das Briefpapier und mit ihm, was nur daneben gilt: Fuß und Ränder sind danach wieder wie im Layout (#665) */
export async function removeBackground(actor: string, profil?: string | null): Promise<void> {
  const settings = sql`${profiles.settings} || ${JSON.stringify(OHNE_BRIEFPAPIER)}::jsonb`;
  await withActor(actor, (tx) =>
    tx.update(profiles).set({ background: null, backgroundFormat: null, backgroundSha256: null, settings, updatedAt: new Date() }).where(genauesProfil(profil)),
  );
}
