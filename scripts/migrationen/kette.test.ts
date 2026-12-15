import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { kette } from "./kette.ts";
import { DRIZZLE, JOURNAL, snapshot } from "./regel.ts";

const START = { idx: 0, tag: "0000_start", when: 10, version: "7", breakpoints: true };
const NEU = { ...START, idx: 1, tag: "0001_bank", when: 20 };
const ERSTE_SQL = `${DRIZZLE}/0000_start.sql`;
const ZWEITE_SQL = `${DRIZZLE}/0001_bank.sql`;

function beispiel() {
  const cwd = mkdtempSync(join(tmpdir(), "haben-kette-"));
  onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
  const datei = (pfad: string, text: string) => writeFileSync(join(cwd, pfad), text);
  const journal = (...entries: (typeof START)[]) => datei(JOURNAL, JSON.stringify({ version: "7", dialect: "postgresql", entries }));
  mkdirSync(join(cwd, DRIZZLE, "meta"), { recursive: true });
  git("init", "-q", "-b", "main");
  datei(ERSTE_SQL, "SELECT 1;");
  datei(snapshot(START.tag), JSON.stringify({ id: "eins", prevId: "00000000-0000-0000-0000-000000000000" }));
  journal(START);
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "Basis");
  datei(ZWEITE_SQL, "SELECT 2;");
  datei(snapshot(NEU.tag), JSON.stringify({ id: "zwei", prevId: "eins" }));
  journal(START, NEU);
  return { datei, journal, loeschen: (pfad: string) => rmSync(join(cwd, pfad)), pruefen: () => kette("main", cwd) };
}

it("prüft auch noch nicht eingecheckte Migrationen gegen den Zielbranch", () => {
  const { pruefen } = beispiel();
  expect(pruefen().eintraege).toEqual([START, NEU]);
});

it.each([ERSTE_SQL, snapshot(START.tag)])("lehnt geänderte Historie in %s ab", (pfad) => {
  const { datei, pruefen } = beispiel();
  datei(pfad, " ");
  expect(pruefen).toThrow(`${pfad} wurde geändert`);
});

it.each([ERSTE_SQL, ZWEITE_SQL, snapshot(START.tag), snapshot(NEU.tag), JOURNAL])("meldet fehlende Datei %s", (pfad) => {
  const { loeschen, pruefen } = beispiel();
  loeschen(pfad);
  expect(pruefen).toThrow(`${pfad} fehlt`);
});

it("meldet den geänderten Journaleintrag des Zielbranches", () => {
  const { journal, pruefen } = beispiel();
  journal({ ...START, when: 9 }, NEU);
  expect(pruefen).toThrow(`${JOURNAL}: Bestehende Einträge`);
});

it.each([
  [{ ...NEU, idx: 2, tag: "0002_bank" }, "Migrationsnummer"],
  [{ ...NEU, tag: "0000_bank" }, "Migrationsnummer"],
  [{ ...NEU, when: 10 }, "Zeitstempel"],
  [{ ...NEU, when: 9 }, "Zeitstempel"],
] as const)("erklärt den Fehler bei %o", (fehler, text) => {
  const { journal, pruefen } = beispiel();
  journal(START, fehler);
  expect(pruefen).toThrow(new RegExp(`${JOURNAL}.*${text}.*${fehler.tag}`));
});

it("meldet den Pfad bei falschem Vorgänger", () => {
  const { datei, pruefen } = beispiel();
  datei(snapshot(NEU.tag), JSON.stringify({ id: "zwei", prevId: "anderer" }));
  expect(pruefen).toThrow(`${snapshot(NEU.tag)}: Falscher Vorgänger`);
});

it.each(["0001_auch.sql", "meta/0002_snapshot.json", "alt.txt"])("meldet nicht zugeordnete Datei %s", (name) => {
  const { datei, pruefen } = beispiel();
  datei(`${DRIZZLE}/${name}`, "Rest");
  expect(pruefen).toThrow(`${DRIZZLE}/${name} ist keinem Journaleintrag zugeordnet`);
});

it("erkennt ein gekürztes Journal auch bei noch vorhandenen Dateien", () => {
  const { journal, pruefen } = beispiel();
  journal();
  expect(pruefen).toThrow(`${JOURNAL}: Keine Migrationen`);
});

it("meldet den Pfad bei unlesbaren Einträgen und Snapshots", () => {
  const { datei, pruefen } = beispiel();
  datei(snapshot(NEU.tag), "null");
  expect(pruefen).toThrow(snapshot(NEU.tag));
  datei(JOURNAL, JSON.stringify({ entries: [START, null] }));
  expect(pruefen).toThrow(JOURNAL);
});

it("erkennt eine erneut vergebene Snapshot-ID auch bei passendem Vorgänger", () => {
  const { datei, pruefen } = beispiel();
  datei(snapshot(NEU.tag), JSON.stringify({ id: "00000000-0000-0000-0000-000000000000", prevId: "eins" }));
  expect(pruefen).toThrow(`${snapshot(NEU.tag)}: Doppelte Snapshot-ID`);
});
