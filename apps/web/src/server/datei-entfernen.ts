import { fileInUse, lockFileRemoval, lockFileUse } from "./db/file-in-use.ts";
import { db, type Tx } from "./db/index.ts";
import { removeFile } from "./storage.ts";

/** Welche der Dateien nach dem Löschen niemand mehr nutzt; in derselben Transaktion fragen */
export async function unusedFiles(tx: Tx, hashes: string[]): Promise<string[]> {
  const unused: string[] = [];
  for (const sha256 of new Set(hashes)) if (!(await fileInUse(tx, sha256))) unused.push(sha256);
  return unused;
}

/**
 * Sperrt Dateien, bevor die Transaktion etwas schreibt, das ins Audit-Log geht. Hochladen sperrt auch erst die Datei und dann
 * die Kette des Audit-Logs; andersherum verklemmten sich beide. Sortiert, damit zwei solche Transaktionen aufeinander warten.
 */
export async function lockFilesFirst(tx: Tx, files: { sha256: string }[]): Promise<void> {
  for (const sha256 of files.map((file) => file.sha256).sort()) await lockFileUse(tx, sha256);
}

/** Nach dem Commit erneut prüfen, ob inzwischen ein Upload oder ein erzeugtes Dokument die Datei nutzt. */
export async function removeFiles(hashes: string[]): Promise<void> {
  for (const sha256 of hashes) {
    await db.transaction(
      async (tx) => {
        await lockFileRemoval(tx, sha256);
        if (!(await fileInUse(tx, sha256))) await removeFile(sha256);
      },
      { isolationLevel: "read committed" },
    );
  }
}
