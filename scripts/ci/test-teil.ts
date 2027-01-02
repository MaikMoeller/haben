/*
 * Verteilt die Vitest-Dateien für die CI nach Dauer (Greedy-LPT) statt alphabetisch wie `vitest --shard`. Alphabetische
 * Blöcke legen alle schnellen Nicht-DB-Tests (components, lib, routes) in Teil 1 und bündeln die schweren Postgres-Tests
 * in den mittleren Teilen. Die Dauer kommt aus der Messung in vitest-laufzeiten.json (`bun scripts/ci/laufzeiten.ts`);
 * für eine Datei ohne Messung schätzt gewichtFuer sie, umgerechnet im Verhältnis der gemessenen Dateien. Die Liste kommt
 * direkt aus `vitest list --filesOnly`, damit immer genau die Konfiguration aus `vitest.config.ts` gilt.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { startRun } from "../../apps/web/src/server/test-db-lauf.ts";

export interface GewichteteDatei {
  pfad: string;
  gewicht: number;
}

const DB_TEST = /\b(?:setupTestDb|testDatabaseUrl)\b/;
const ECHTE_PDF = /echtePdf\s*:\s*true/;
const TEST_AUFRUF = /\b(?:it|test)\s*(?:\.\s*(?:each|concurrent|skipIf)\s*)?\(/g;
const EACH_MATRIX = /\b(?:it|test|describe)\s*\.\s*each\s*\(/g;
const ISOLATION_NOETIG =
  /\bvi\.(?:mock|doMock|stubEnv|stubGlobal|useFakeTimers|resetModules|spyOn)\b|\bprocess\.env(?:\.[A-Za-z0-9_]+|\[[^\]]+\])\s*(?:\?\?|\|\||&&|\+)?=(?!=)|\bdelete\s+process\.env\b|\bObject\.assign\(\s*process\.env\b|\bReflect\.(?:set|deleteProperty)\(\s*process\.env\b|\bcloseDatabase\b|\bfreshDb\b|\bglobalThis\b|\bglobal\.fetch\b|\b(?:redirectTempDirs|removeAbandonedRunDirs|createRunDir|bank-sync|eb-zugang|runDuePruefwertMail|bankabrufTest)\b|@vitest-environment/;

/**
 * Prüft, ob eine Testdatei Modul-Mocks, Env-Schreibzugriffe, Global-Änderungen oder eigene Umgebungen nutzt und daher
 * isoliert laufen muss. Reines Lesen von `process.env` (z. B. `TEST_DATABASE_URL`, `CI`) verlangt keine Isolation.
 * Geprüft wird nur die Datei selbst: Ein Helfer, der für sie eigene Werte in `process.env` setzt, steht mit Namen in
 * ISOLATION_NOETIG. `setupTestDb` gehört nicht dazu, es setzt überall dieselben.
 */
export function brauchtIsolation(inhalt: string): boolean {
  return ISOLATION_NOETIG.test(inhalt);
}

/** Schätzt das Laufzeitgewicht einer Testdatei anhand von DB-Nutzung, Testzahl, Matrizen, Umfang und echtem Typst-Rendering */
export function gewichtFuer(inhalt: string, pfad = ""): number {
  const tests = inhalt.match(TEST_AUFRUF)?.length ?? 0;
  const zeilen = inhalt.split("\n").length;
  if (DB_TEST.test(inhalt)) {
    const matrizen = inhalt.match(EACH_MATRIX)?.length ?? 0;
    const faktor = ECHTE_PDF.test(inhalt) || pfad.endsWith("layouts.test.ts") ? 2 : 1;
    const isoliertBonus = brauchtIsolation(inhalt) ? 5 : 0;
    return Math.max(15, Math.round((10 + tests * 2 + matrizen * 20 + Math.floor(zeilen / 15) + isoliertBonus) * faktor));
  }
  if (pfad.includes("packages/dokumente/") && pfad.includes("layout")) return Math.max(10, tests * 3);
  return Math.max(1, Math.floor(tests / 10));
}

const MIGRATIONSTEST = /(?:^|\/)apps\/web\/src\/server\/db\/migrate-[^/]+\.test\.ts$/;
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\bvi\.importActual(?:<[^(]*>)?\(\s*)["'`]([^"'`]+)["'`]/g;

/**
 * Prüft eine festgeschriebene Migration und sonst nichts: Der Test liegt in server/db und nimmt aus dem Repository nur
 * die Datenbank (server/db) und die Hilfen server/test-*.ts. Sein Ergebnis kann sich nur ändern, wenn sich dort, in
 * packages/core oder in drizzle/ etwas ändert; das meldet in ci.yml die Ausgabe `migrationen` des Jobs changes.
 */
export function istReinerMigrationstest(inhalt: string, pfad: string): boolean {
  if (!MIGRATIONSTEST.test(pfad)) return false;
  return [...inhalt.matchAll(IMPORT)].every(
    ([, ziel]) => !/^(?:\.|@\/|~\/|@haben\/)/.test(ziel!) || /^\.\/[^/]+$|^\.\.\/test-[^/]+\.ts$|^@haben\/core$/.test(ziel!),
  );
}

/** Verteilt Dateien deterministisch per Greedy-LPT (schwerste zuerst in den jeweils leichtesten Teil) auf `gesamt` Teile */
export function verteileDateien(dateien: readonly GewichteteDatei[], gesamt: number): string[][] {
  if (!Number.isInteger(gesamt) || gesamt < 1) throw new Error(`Ungültige Anzahl Teile: ${gesamt}`);
  const sortiert = [...dateien].sort((a, b) => b.gewicht - a.gewicht || a.pfad.localeCompare(b.pfad));
  const teile: string[][] = Array.from({ length: gesamt }, () => []);
  const summen = Array.from({ length: gesamt }, () => 0);
  for (const { pfad, gewicht } of sortiert) {
    let ziel = 0;
    for (let i = 1; i < gesamt; i++) if (summen[i]! < summen[ziel]!) ziel = i;
    teile[ziel]!.push(pfad);
    summen[ziel]! += gewicht;
  }
  return teile;
}

/**
 * Gewicht je Datei in Millisekunden: gemessen, wo es eine Messung gibt; sonst die Schätzung aus gewichtFuer, mal dem
 * Verhältnis von Messung zu Schätzung über alle gemessenen Dateien
 */
export function gewichteNachMessung(geschaetzt: readonly GewichteteDatei[], gemessen: Readonly<Record<string, number>>): GewichteteDatei[] {
  const mitMessung = geschaetzt.filter(({ pfad }) => gemessen[pfad] !== undefined);
  const summeGeschaetzt = mitMessung.reduce((summe, { gewicht }) => summe + gewicht, 0);
  const summeGemessen = mitMessung.reduce((summe, { pfad }) => summe + gemessen[pfad]!, 0);
  const faktor = summeGeschaetzt > 0 && summeGemessen > 0 ? summeGemessen / summeGeschaetzt : 1;
  return geschaetzt.map(({ pfad, gewicht }) => ({ pfad, gewicht: gemessen[pfad] ?? gewicht * faktor }));
}

/** Parst `<teil>/<gesamt>` (1-basiert) */
export function parseTeilAngabe(angabe: string): { teil: number; gesamt: number } {
  const treffer = /^(\d+)\/(\d+)$/.exec(angabe.trim());
  if (!treffer) throw new Error(`Erwartet <teil>/<gesamt>, erhalten: „${angabe}“`);
  const teil = Number(treffer[1]);
  const gesamt = Number(treffer[2]);
  if (teil < 1 || gesamt < 1 || teil > gesamt) throw new Error(`Teil ${teil} außerhalb von 1..${gesamt}`);
  return { teil, gesamt };
}

/** Ab so vielen Sekunden auf dem Runner warnt die CI bei einer neuen Testdatei */
export const NEUE_DATEI_GRENZE = 30;

/** Eine Testdatei im JSON-Bericht von Vitest; Zeiten in Millisekunden, der Name ist der ganze Pfad */
export interface BerichtDatei {
  name: string;
  startTime: number;
  endTime: number;
}

/**
 * Warnungen für GitHub zu langsamen Testdateien, die vitest-laufzeiten.json noch nicht kennt. Mitte Dezember 2026 wuchs die
 * Testzeit binnen zwei Wochen auf fast das Vierfache, fast nur durch neue Dateien, ohne dass es im Pull Request auffiel.
 */
export function warnungenNeueDateien(bericht: readonly BerichtDatei[], gemessen: Readonly<Record<string, number>>, wurzel: string): string[] {
  return bericht
    .map(({ name, startTime, endTime }) => ({ pfad: relative(wurzel, name), sekunden: Math.round((endTime - startTime) / 1000) }))
    .filter(({ pfad, sekunden }) => sekunden > NEUE_DATEI_GRENZE && gemessen[pfad] === undefined)
    .map(
      ({ pfad, sekunden }) =>
        `::warning file=${pfad}::Neue Testdatei braucht ${sekunden} s (Richtwert ${NEUE_DATEI_GRENZE} s): Abläufe zusammenlegen oder weniger Kombinationen prüfen (docs/entwicklung-tests.md, Tests)`,
    );
}

/** In der CI schreibt Vitest zusätzlich einen JSON-Bericht nach `bericht`; ohne --reporter nähme es dort `default` und `github-actions` */
function starteVitest(optionen: readonly string[], dateien: readonly string[], vorlagePfad: string, bericht?: string): number {
  if (dateien.length === 0) return 0;
  const berichte = bericht ? ["--reporter=default", "--reporter=github-actions", "--reporter=json", `--outputFile.json=${bericht}`] : [];
  const res = spawnSync("bun", ["--bun", "vitest", "run", ...berichte, ...optionen, ...dateien], {
    stdio: "inherit",
    env: { ...process.env, HABEN_TEST_VORLAGE_JSON: vorlagePfad },
  });
  return res.status ?? 1;
}

if (import.meta.main) {
  const [angabe, ...rest] = process.argv.slice(2);
  if (!angabe) {
    console.error("Aufruf: bun scripts/ci/test-teil.ts <teil>/<gesamt> [vitest-optionen…]");
    process.exit(2);
  }
  const { teil, gesamt } = parseTeilAngabe(angabe);
  const alle = execFileSync("bun", ["--bun", "vitest", "list", "--filesOnly"], { encoding: "utf8" })
    .split("\n")
    .map((zeile) => zeile.trim())
    .filter((zeile) => zeile.endsWith(".test.ts"));
  const inhalte = new Map(alle.map((pfad) => [pfad, readFileSync(pfad, "utf8")]));
  const liste = process.env.OHNE_MIGRATIONSTESTS === "1" ? alle.filter((pfad) => !istReinerMigrationstest(inhalte.get(pfad)!, pfad)) : alle;
  if (liste.length < alle.length) console.log(`Ohne ${alle.length - liste.length} Tests festgeschriebener Migrationen (OHNE_MIGRATIONSTESTS)`);
  const gemessen = (JSON.parse(readFileSync(new URL("./vitest-laufzeiten.json", import.meta.url), "utf8")) as { dateien: Record<string, number> }).dateien;
  const dateien = gewichteNachMessung(
    liste.map((pfad) => ({ pfad, gewicht: gewichtFuer(inhalte.get(pfad)!, pfad) })),
    gemessen,
  );
  // Geteilte und isolierte Dateien getrennt per LPT verteilen, damit kein Teil deutlich mehr isolierte Import-Last trägt
  const ohneIsolation =
    verteileDateien(
      dateien.filter(({ pfad }) => !brauchtIsolation(inhalte.get(pfad)!)),
      gesamt,
    )[teil - 1] ?? [];
  const mitIsolation =
    verteileDateien(
      dateien.filter(({ pfad }) => brauchtIsolation(inhalte.get(pfad)!)),
      gesamt,
    )[gesamt - teil] ?? [];
  console.log(
    `Vitest-Teil ${teil}/${gesamt}: ${ohneIsolation.length + mitIsolation.length} von ${dateien.length} Dateien (${ohneIsolation.length} geteilt, ${mitIsolation.length} isoliert)`,
  );
  const ordner = mkdtempSync(join(tmpdir(), "vitest-bericht-"));
  // Beide Aufrufe von Vitest teilen sich Vorlage und Worker-Datenbanken: Sie gehören diesem Lauf, der sie am Ende löscht
  const endRun = process.env.TEST_DATABASE_URL ? await startRun(process.env.TEST_DATABASE_URL) : undefined;
  try {
    const vorlagePfad = join(ordner, "vorlage.json");
    const berichte = process.env.GITHUB_ACTIONS ? [join(ordner, "geteilt.json"), join(ordner, "isoliert.json")] : [];
    const s1 = starteVitest(["--no-isolate", ...rest], ohneIsolation, vorlagePfad, berichte[0]);
    const s2 = starteVitest(rest, mitIsolation, vorlagePfad, berichte[1]);
    for (const bericht of berichte.filter((pfad) => existsSync(pfad))) {
      const { testResults } = JSON.parse(readFileSync(bericht, "utf8")) as { testResults: BerichtDatei[] };
      for (const warnung of warnungenNeueDateien(testResults, gemessen, process.cwd())) console.log(warnung);
    }
    process.exitCode = s1 || s2;
  } finally {
    await endRun?.();
    rmSync(ordner, { recursive: true, force: true });
  }
}
