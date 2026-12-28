import type { Logo, QuoteDocument } from "@haben/dokumente";
import { bildFormat } from "@haben/core";
import type { Db, Tx } from "../../db/index.ts";
import { loadFile } from "../../storage.ts";
import { knownArticleImages } from "../stammdaten/index.ts";
import { QuoteError } from "./quote-error.ts";

/*
 * Bilder der Artikel an Angebotspositionen (#3342). Die Position trägt den SHA-256 des Bilds: Ein neues oder gelöschtes Bild
 * am Artikel ändert kein Angebot. `hideImage` blendet es auf dem Blatt aus, an der Position bleibt es.
 */

export interface LineImage {
  imageSha256?: string | null | undefined;
  hideImage?: boolean | null | undefined;
}

/** So viel Platz haben alle Bilder eines Angebots zusammen im PDF, damit es noch durch eine E-Mail passt */
export const QUOTE_IMAGES_BYTES = 10 * 1024 * 1024;

/** Bild und Schalter einer Position als Eingabe, aus der gespeicherten Zeile */
export const lineImage = (line: LineImage) => ({ imageSha256: line.imageSha256 ?? null, hideImage: line.hideImage ?? false });

/** Die Spalten dazu; ohne Bild und bei sichtbarem Bild bleibt hide_image leer */
export const lineImageColumns = (line: LineImage) => ({
  imageSha256: line.imageSha256 ?? null,
  hideImage: line.imageSha256 && line.hideImage ? true : null,
});

/** Dateien der Positionen, jede einmal */
export const lineImageHashes = (lines: readonly LineImage[]) => [...new Set(lines.flatMap(({ imageSha256 }) => imageSha256 ?? []))];

/** Dieselben für lockFilesFirst */
export const lineImageFiles = (lines: readonly LineImage[]) => lineImageHashes(lines).map((sha256) => ({ sha256 }));

/**
 * Nimmt nur Bilder, die an einem Artikel oder einer Position stehen; irgendeine andere Datei aus dem Speicher käme sonst auf das
 * Blatt. Vorher mit lockFilesFirst sperren. Ein ausgeblendetes, das es nicht mehr gibt, fällt weg.
 */
export async function withKnownImages<L extends LineImage>(tx: Tx, lines: L[]): Promise<L[]> {
  const known = await knownArticleImages(tx, lineImageHashes(lines));
  return lines.map((line, index) => {
    if (!line.imageSha256 || known.has(line.imageSha256)) return line;
    if (line.hideImage) return { ...line, imageSha256: null };
    throw new QuoteError(`Position ${index + 1}: Das Bild gibt es nicht mehr. Blende es aus oder füge den Artikel neu ein.`);
  });
}

/** Das Angebot mit den sichtbaren Bildern; `lines` sind die Positionen in der Reihenfolge des Dokuments. Dasselbe Bild kommt nur einmal ins PDF */
export async function withLineImages(q: Db | Tx, doc: QuoteDocument, lines: readonly LineImage[]): Promise<QuoteDocument> {
  const visible = lines.map((line) => (line.hideImage ? {} : line));
  const images = new Map<string, Logo>();
  // Nur bekannte Bilder: In der Vorschau kommt der SHA-256 ungeprüft aus dem Browser
  for (const sha256 of await knownArticleImages(q, lineImageHashes(visible))) {
    const data = await loadFile(sha256);
    images.set(sha256, { data, format: bildFormat(data) ?? "jpg" });
  }
  if ([...images.values()].reduce((sum, { data }) => sum + data.length, 0) > QUOTE_IMAGES_BYTES) {
    throw new QuoteError(`Die Bilder im Angebot sind zusammen größer als ${QUOTE_IMAGES_BYTES / 1024 / 1024} MB. Blende einige aus.`);
  }
  return {
    ...doc,
    lines: doc.lines.map((line, index) => {
      const image = images.get(visible[index]?.imageSha256 ?? "");
      return image ? { ...line, image } : line;
    }),
  };
}
