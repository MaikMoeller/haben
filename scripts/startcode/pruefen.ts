import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { einstieg, GRENZE_KB, startDateien } from "./regel.ts";

/* Misst nach `bun run build`, wie viel gemeinsamen Code der Browser beim ersten Aufruf jeder Seite lädt (regel.ts). Fehler über GRENZE_KB. */

const ausgabe = fileURLToPath(new URL("../../apps/web/.output", import.meta.url));
const assets = join(ausgabe, "public/assets");

/** Größe wie ausgeliefert; sehr kleine Dateien komprimiert der Build nicht */
function groesse(datei: string): number {
  const pfad = join(assets, datei);
  return statSync(existsSync(`${pfad}.br`) ? `${pfad}.br` : pfad).size;
}

const kb = (bytes: number) => Math.round(bytes / 1024);

const start = readdirSync(join(ausgabe, "server"))
  .filter((name) => name.startsWith("_tanstack-start-manifest"))
  .map((name) => einstieg(readFileSync(join(ausgabe, "server", name), "utf8")))
  .find((name) => name !== undefined);
if (!start) throw new Error("Einstieg nicht gefunden: Fehlt `bun run build`, oder heißt das Manifest von TanStack Start anders?");

const dateien = startDateien(start, (datei) => readFileSync(join(assets, datei), "utf8"))
  .map((datei) => ({ datei, bytes: groesse(datei) }))
  .sort((a, b) => b.bytes - a.bytes);
// Nur der Einstieg allein hieße, dass der Build den Router anders lädt und die Messung nichts mehr misst
if (dateien.length < 10) throw new Error(`Nur ${dateien.length} Dateien ab ${start}: Lädt der Einstieg den Router noch mit import()?`);

const summe = dateien.reduce((s, d) => s + d.bytes, 0);
console.log(`Code beim Start: ${kb(summe)} KB in ${dateien.length} Dateien (brotli), Grenze ${GRENZE_KB} KB`);
if (summe > GRENZE_KB * 1024) {
  console.error(
    "Zu viel. Meist holt eine Seite in loader, beforeLoad, validateSearch, loaderDeps oder head etwas aus einer .tsx-Datei; es gehört in eine .ts-Datei ohne Komponenten. Auch ein type mit typeof auf eine Funktion hält deren Importe fest.",
  );
  for (const { datei, bytes } of dateien.slice(0, 15)) console.error(`  ${kb(bytes)} KB  ${datei}`);
  process.exit(1);
}
