import { ARTIKELBILD_BYTES, ARTIKELBILD_PIXEL, bildFormat, bildMasse } from "@haben/core";
import { embedsInPdf } from "@haben/dokumente";
import { inArray } from "drizzle-orm";
import { lockFileUse } from "../../db/file-in-use.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { loadFile, sha256Of, storeFile } from "../../storage.ts";

/*
 * Bild eines Artikels für Angebote (#3342): PNG oder JPEG im Dokumentenspeicher, am Artikel steht der SHA-256. Eine
 * Angebotsposition übernimmt den SHA-256 und behält ihn, auch wenn der Artikel später ein anderes Bild bekommt oder keins.
 */

export class ArticleImageError extends UserError {}

/** Neues Bild beim Speichern eines Artikels: Datei = ersetzen, null = löschen, undefined = bleibt */
export type ArticleImageChange = Uint8Array | null | undefined;

/** Der Browser verkleinert das Bild schon (lib/artikelbild.ts); hier gelten dieselben Grenzen für jeden Aufruf */
export async function checkArticleImage(data: Uint8Array): Promise<void> {
  if (data.length === 0) throw new ArticleImageError("Die Datei ist leer.");
  if (data.length > ARTIKELBILD_BYTES) throw new ArticleImageError(`Das Bild darf höchstens ${ARTIKELBILD_BYTES / 1024} KB groß sein.`);
  const format = bildFormat(data);
  if (!format) throw new ArticleImageError("Als Artikelbild gehen PNG und JPEG.");
  // Vor dem Einbetten: Eine kleine Datei kann ausgepackt Gigabytes groß sein
  const masse = bildMasse(data);
  if (!masse?.breite || !masse.hoehe) throw new ArticleImageError("Das Bild ist beschädigt.");
  if (Math.max(masse.breite, masse.hoehe) > ARTIKELBILD_PIXEL) {
    throw new ArticleImageError(`Das Bild darf höchstens ${ARTIKELBILD_PIXEL} Pixel breit und hoch sein.`);
  }
  if (!embedsInPdf({ data, format })) {
    throw new ArticleImageError("Das Bild lässt sich nicht in ein PDF einbetten. Speichere es als PNG oder als JPEG in RGB.");
  }
}

/** Spalte zum neuen Bild, leer ohne Änderung. Vor dem ersten Schreiben aufrufen: erst die Sperre der Datei, dann die Kette des Audit-Logs */
export async function storeArticleImage(tx: Tx, image: ArticleImageChange): Promise<{ imageSha256?: string | null }> {
  if (!image) return image === null ? { imageSha256: null } : {};
  await lockFileUse(tx, sha256Of(image));
  return { imageSha256: await storeFile(image, tx) };
}

const { articles, quoteLines } = schema;

/** Welche der SHA-256 ein Bild an einem Artikel oder einer Angebotsposition sind; andere Dateien im Speicher gibt Haben so nicht heraus */
export async function knownArticleImages(q: Db | Tx, hashes: readonly string[]): Promise<Set<string>> {
  if (hashes.length === 0) return new Set();
  const rows = await q
    .select({ sha256: articles.imageSha256 })
    .from(articles)
    .where(inArray(articles.imageSha256, [...hashes]))
    .union(
      q
        .select({ sha256: quoteLines.imageSha256 })
        .from(quoteLines)
        .where(inArray(quoteLines.imageSha256, [...hashes])),
    );
  return new Set(rows.flatMap(({ sha256 }) => sha256 ?? []));
}

/** Das Bild für den Browser; null, wenn es keins mit diesem SHA-256 gibt. Der Wert kommt aus der Adresse, ein Nullbyte darin lehnt Postgres ab */
export async function loadArticleImage(sha256: string) {
  if (!/^[0-9a-f]{64}$/.test(sha256) || !(await knownArticleImages(db, [sha256])).has(sha256)) return null;
  const bytes = await loadFile(sha256);
  const format = bildFormat(bytes);
  return { bytes, mimeType: format === "png" ? "image/png" : "image/jpeg", filename: `artikelbild.${format ?? "jpg"}` };
}
