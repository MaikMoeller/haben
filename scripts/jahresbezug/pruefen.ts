import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { type Erlaubt, geraeumteStellen, jahresStellen, neueStellen, stellenListe } from "./regel.ts";

/*
 * Prüft die TS- und TSX-Dateien unter apps/ und packages/ außer packages/core auf Stellen, die ein Jahr selbst rechnen
 * (regel.ts). Tests und Ende-zu-Ende-Tests zählen nicht. Läuft mit `bun run lint`: Fehler für neue Stellen, die nicht
 * in altstellen.json stehen, Hinweise ohne Abbruch für Stellen, die nicht mehr vorkommen.
 * `--aufraeumen` nimmt geräumte Stellen aus altstellen.json; `--erfassen` nimmt alle heutigen auf (nur bei der Einführung).
 */

const root = fileURLToPath(new URL("../..", import.meta.url));
const listFile = fileURLToPath(new URL("altstellen.json", import.meta.url));
const core = join(root, "packages/core");
const AUSSER = new Set(["node_modules", "dist", "e2e", ".output", ".vinxi"]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return AUSSER.has(entry.name) || path === core ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.(test|d)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const files = ["apps", "packages"].flatMap((dir) => sourceFiles(join(root, dir)));
const found = Object.fromEntries(files.map((file) => [relative(root, file), jahresStellen(readFileSync(file, "utf8"), file)]));
const allowed: Erlaubt = JSON.parse(readFileSync(listFile, "utf8"));

const write = (list: Erlaubt) => writeFileSync(listFile, `${JSON.stringify(list, null, 2)}\n`);

if (process.argv.includes("--erfassen")) {
  write(stellenListe(found));
} else if (process.argv.includes("--aufraeumen")) {
  write(stellenListe(found, allowed));
} else {
  for (const { file, message } of geraeumteStellen(found, allowed)) console.log(`Hinweis: ${file}  ${message}`);
  const errors = neueStellen(found, allowed);
  for (const { file, message } of errors) console.error(`${file}  ${message}`);
  if (errors.length > 0) {
    console.error(`\nJahresbezug: ${errors.length} ${errors.length === 1 ? "Stelle rechnet" : "Stellen rechnen"} ein Jahr selbst, nicht in altstellen.json`);
    process.exit(1);
  }
}
