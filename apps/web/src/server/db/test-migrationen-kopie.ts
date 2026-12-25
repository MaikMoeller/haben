import { cpSync } from "node:fs";

/**
 * Kopiert den Migrationsordner für einen Test, der vor einer Migration anfängt. Ohne die Schnappschüsse in `meta/`: Der
 * Migrator liest nur das Journal und die SQL-Dateien, und je Kopie füllten sie über 250 MB Arbeitsspeicher (TMPDIR in der CI).
 */
export function kopiereMigrationen(quelle: string, ziel: string): void {
  cpSync(quelle, ziel, { recursive: true, filter: (pfad) => !pfad.endsWith("_snapshot.json") });
}
