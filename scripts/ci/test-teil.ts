/*
 * Verteilt die Vitest-Dateien für die CI nach Dauer (Greedy-LPT) statt alphabetisch wie `vitest --shard`. Alphabetische
 * Blöcke legen alle schnellen Nicht-DB-Tests (components, lib, routes) in Teil 1 und bündeln die schweren Postgres-Tests
 * in den mittleren Teilen. Die Dauer kommt aus der Messung in vitest-laufzeiten.json (`bun scripts/ci/laufzeiten.ts`);
 * für eine Datei ohne Messung schätzt gewichtFuer sie, umgerechnet im Verhältnis der gemessenen Dateien. Die Liste kommt
 * direkt aus `vitest list --filesOnly`, damit immer genau die Konfiguration aus `vitest.config.ts` gilt.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

export interface GewichteteDatei {
  pfad: string;
  gewicht: number;
}

const DB_TEST = /\b(?:setupTestDb|testDatabaseUrl)\b/;
const ECHTE_PDF = /echtePdf\s*:\s*true/;
const TEST_AUFRUF = /\b(?:it|test)\s*(?:\.\s*(?:each|concurrent|skipIf)\s*)?\(/g;
const EACH_MATRIX = /\b(?:it|test|describe)\s*\.\s*each\s*\(/g;
const ISOLATION_NOETIG =
  /\bvi\.(?:mock|doMock|stubEnv|stubGlobal|useFakeTimers|resetModules|spyOn)\b|\bprocess\.env\b|\bcloseDatabase\b|\bfreshDb\b|\bglobalThis\b|\bglobal\.fetch\b|\b(?:redirectTempDirs|removeAbandonedRunDirs|createRunDir|bank-sync|eb-zugang|runDuePruefwertMail|bankabrufTest)\b|@vitest-environment/;

/**
 * Prüft, ob eine Testdatei Modul-Mocks, Env-/Global-Änderungen oder eigene Umgebungen nutzt und daher isoliert laufen muss.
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

/**
 * Vorlast von Teil 1 in Millisekunden der Messung: der Schritt „PDF-Funktionen ohne Poppler“ in ci.yml läuft nur dort,
 * rund 70 s; in 70 s schaffen die vier Worker etwa 250 s gemessene Dateidauer (Lauf 50455369663)
 */
export const VORLAST_TEIL_1 = 250_000;

/**
 * Verteilt Dateien deterministisch per Greedy-LPT (schwerste zuerst in den jeweils leichtesten Teil) auf `gesamt` Teile;
 * `vorlast[i]` steht schon vorher in Teil i+1
 */
export function verteileDateien(dateien: readonly GewichteteDatei[], gesamt: number, vorlast: readonly number[] = []): string[][] {
  if (!Number.isInteger(gesamt) || gesamt < 1) throw new Error(`Ungültige Anzahl Teile: ${gesamt}`);
  const sortiert = [...dateien].sort((a, b) => b.gewicht - a.gewicht || a.pfad.localeCompare(b.pfad));
  const teile: string[][] = Array.from({ length: gesamt }, () => []);
  const summen = Array.from({ length: gesamt }, (_, i) => vorlast[i] ?? 0);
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

function starteVitest(optionen: readonly string[], dateien: readonly string[]): number {
  if (dateien.length === 0) return 0;
  const res = spawnSync("bun", ["--bun", "vitest", "run", ...optionen, ...dateien], { stdio: "inherit" });
  return res.status ?? 1;
}

if (import.meta.main) {
  const [angabe, ...rest] = process.argv.slice(2);
  if (!angabe) {
    console.error("Aufruf: bun scripts/ci/test-teil.ts <teil>/<gesamt> [vitest-optionen…]");
    process.exit(2);
  }
  const { teil, gesamt } = parseTeilAngabe(angabe);
  const liste = execFileSync("bun", ["--bun", "vitest", "list", "--filesOnly"], { encoding: "utf8" })
    .split("\n")
    .map((zeile) => zeile.trim())
    .filter((zeile) => zeile.endsWith(".test.ts"));
  const inhalte = new Map(liste.map((pfad) => [pfad, readFileSync(pfad, "utf8")]));
  const gemessen = (JSON.parse(readFileSync(new URL("./vitest-laufzeiten.json", import.meta.url), "utf8")) as { dateien: Record<string, number> }).dateien;
  const dateien = gewichteNachMessung(
    liste.map((pfad) => ({ pfad, gewicht: gewichtFuer(inhalte.get(pfad)!, pfad) })),
    gemessen,
  );
  const gewaehlt = verteileDateien(dateien, gesamt, [VORLAST_TEIL_1])[teil - 1] ?? [];
  const ohneIsolation = gewaehlt.filter((pfad) => !brauchtIsolation(inhalte.get(pfad)!));
  const mitIsolation = gewaehlt.filter((pfad) => brauchtIsolation(inhalte.get(pfad)!));
  console.log(
    `Vitest-Teil ${teil}/${gesamt}: ${gewaehlt.length} von ${dateien.length} Dateien (${ohneIsolation.length} geteilt, ${mitIsolation.length} isoliert)`,
  );
  const s1 = starteVitest(["--no-isolate", ...rest], ohneIsolation);
  const s2 = starteVitest(rest, mitIsolation);
  process.exit(s1 || s2);
}
