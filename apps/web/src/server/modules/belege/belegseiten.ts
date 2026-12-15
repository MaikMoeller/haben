import { createPdfReader, type PdfReader } from "@speicherstadt/pdf";
import { eq } from "drizzle-orm";
import { type ArchivSeitenquelle, SEITEN_HOECHSTENS, type SeitenAngaben } from "../../../lib/belegseiten.ts";
import { darf, type Rolle } from "../../../lib/rollen.ts";
import { db, schema } from "../../db/index.ts";
import { env } from "../../env.ts";
import { loadFile } from "../../storage.ts";
import { type Belegseiten, belegseiten } from "./belegseiten-merker.ts";

export type { Seitentext } from "./belegseiten-merker.ts";

/* Die Seiten aus Ablage und Archiv: Datei-ID → Prüfsumme → belegseiten-merker.ts. */

/** Mehr Wörter hat keine Belegseite; darüber fehlt der Rest in der Textebene */
const WOERTER_HOECHSTENS = 5000;

/**
 * Prozessweit statt je Modul: Im Build bringen Nitro-Plugins und SSR-Bundle je eine eigene Kopie dieser Datei mit (wie
 * db/index.ts). Leser, Merker und Kontingent eines Nutzers gehören zu allen Aufrufwegen.
 */
const LESER = Symbol.for("haben.belegseiten");
const prozessweit = globalThis as { [LESER]?: { leser: PdfReader; fuerNutzer: ReturnType<typeof belegseiten> } };

/** Der gebaute Server nennt den Einstieg des Prozesses in PDF_WORKER_PATH, im Entwicklungsserver startet der Baustein seinen eigenen. */
function seiten(nutzer: string): Belegseiten {
  const vorhanden = prozessweit[LESER];
  if (vorhanden) return vorhanden.fuerNutzer(nutzer);
  const einstieg = env().PDF_WORKER_PATH;
  const pdfLeser = createPdfReader({
    maxPages: SEITEN_HOECHSTENS,
    maxWords: WOERTER_HOECHSTENS,
    ...(einstieg ? { workerCommand: [process.execPath, einstieg] } : {}),
  });
  const fuerNutzer = belegseiten(pdfLeser);
  prozessweit[LESER] = { leser: pdfLeser, fuerNutzer };
  return fuerNutzer(nutzer);
}

/**
 * Beendet den Prozess, der PDFs liest, und lehnt ab, was noch wartet, damit der Server sich beenden kann: Jeder
 * laufende und wartende Auftrag hielte ihn sonst am Leben, bis zur Zeitgrenze des Lesers je Auftrag.
 */
export function schliesseBelegseiten(): void {
  prozessweit[LESER]?.leser.close();
  delete prozessweit[LESER];
}

type ArchivSeitenzugriff = { quelle: ArchivSeitenquelle; rolle: Rolle };

const archivDateien = { altbeleg: schema.lexofficeVoucherFiles, auftrag: schema.legacyOrderFiles };

/** Archivdateien gehen wie beim Original-Download nur an den Inhaber. Jede Quelle sucht nur in ihrer Tabelle. */
async function pdfBeleg(id: string, archiv?: ArchivSeitenzugriff): Promise<string | null> {
  if (archiv && !darf(archiv.rolle, "inhaber")) return null;
  const tabelle = archiv ? archivDateien[archiv.quelle] : schema.documents;
  const [doc] = await db.select({ sha256: tabelle.sha256, mimeType: tabelle.mimeType }).from(tabelle).where(eq(tabelle.id, id));
  return doc?.mimeType === "application/pdf" ? doc.sha256 : null;
}

/** Null: kein Beleg mit dieser ID oder kein PDF */
export async function belegSeitenAngaben(nutzer: string, id: string, archiv?: ArchivSeitenzugriff): Promise<SeitenAngaben | null> {
  const sha256 = await pdfBeleg(id, archiv);
  return sha256 ? seiten(nutzer).angaben(sha256, () => loadFile(sha256)) : null;
}

export async function belegSeitenbild(nutzer: string, id: string, seite: number, breite: number, archiv?: ArchivSeitenzugriff) {
  const sha256 = await pdfBeleg(id, archiv);
  return sha256 ? seiten(nutzer).bild(sha256, () => loadFile(sha256), seite, breite) : null;
}

export async function belegSeitentext(nutzer: string, id: string, seite: number, archiv?: ArchivSeitenzugriff) {
  const sha256 = await pdfBeleg(id, archiv);
  return sha256 ? seiten(nutzer).text(sha256, () => loadFile(sha256), seite) : null;
}

/** Wo ein Text im PDF steht, für die Suche in der Vorschau; null: kein Beleg mit dieser ID, kein PDF oder nicht lesbar */
export async function belegSuche(nutzer: string, id: string, text: string, archiv?: ArchivSeitenzugriff) {
  const sha256 = await pdfBeleg(id, archiv);
  return sha256 ? seiten(nutzer).suche(sha256, () => loadFile(sha256), text) : null;
}
