import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { kalenderjahr } from "@haben/core";
import { afterAll, describe, expect, it } from "vitest";
import { compileMockEric } from "../../../../../../packages/elster/test-fixtures/mock-eric.ts";
import { today } from "../../today.ts";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));
const mockHome = compileMockEric(45);
const dirs: string[] = [];
afterAll(() => {
  for (const dir of [...dirs, mockHome]) if (dir) rmSync(dir, { recursive: true, force: true });
});
const neu = (praefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), praefix));
  dirs.push(dir);
  return dir;
};
const leer = neu("haben-eric-pruefen-cli-");

/** Kopie des Nachbaus mit dem Prüf-Plugin der UStVA */
const ericMitPlugin = () => {
  const home = neu("haben-eric-pruefen-cli-eric-");
  cpSync(mockHome!, home, { recursive: true });
  mkdirSync(join(home, "lib/plugins"));
  writeFileSync(join(home, "lib/plugins", `libcheckUStVA_${kalenderjahr(today())}.so`), "");
  return home;
};

/**
 * Der Nachbau ist für den Rechner der Tests übersetzt, der echte ERiC nur für Linux x86_64. Auf anderen Architekturen
 * verlangt die Prüfung deshalb ERIC_WORKER_COMMAND; für den Nachbau startet er den Worker wie ohne Befehl auf x86_64
 * mit der eigenen Laufzeit (#3393).
 */
const NATIVER_WORKER: Record<string, string> = process.arch === "x64" ? {} : { ERIC_WORKER_COMMAND: `${process.execPath} --no-env-file` };

/** Jeder Test startet den Befehl als Prozess, mit ERiC dazu je Probe einen Worker; unter Last dauert das länger als 5 s */
const PROZESS = { timeout: 60_000 };

/** Ohne Datenbank und ohne Schlüssel der App: Der Befehl darf beides nicht brauchen. umgebung kann NATIVER_WORKER ersetzen. */
function haben(args: string[], umgebung: Record<string, string>) {
  const { PATH, HOME, TMPDIR } = process.env;
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    timeout: 30_000,
    env: { PATH, HOME, TMPDIR, ERIC_DIR: leer, ...NATIVER_WORKER, ...umgebung },
  });
}

describe("haben eric pruefen", PROZESS, () => {
  it("ohne ERiC: nennt das, Exit-Code 1", () => {
    const r = haben(["eric", "pruefen"], { ELSTER_HERSTELLER_ID: "12345" });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("✗ Kein ERiC gefunden: ERIC_HOME setzen oder ERiC in Haben unter Einstellungen › ELSTER › ERiC herunterladen.");
  });

  it("--json für Skripte, ohne Hersteller-ID: nennt sie, Exit-Code 1", () => {
    const r = haben(["eric", "pruefen", "--json"], { ELSTER_HERSTELLER_ID: "" });
    expect(r.status).toBe(1);
    const json = JSON.parse(r.stdout) as { ok: boolean; fehler: string[] };
    expect(json.ok).toBe(false);
    expect(json.fehler).toContain("Es fehlt die eigene Hersteller-ID (ELSTER_HERSTELLER_ID).");
  });

  it("ein unbekannter Unterbefehl ist ein Aufruffehler mit Hilfe, Exit-Code 2", () => {
    for (const args of [["eric"], ["eric", "senden"], ["status", "eric"]]) {
      const r = haben(args, {});
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("haben eric pruefen [--json]");
    }
  });

  it("die Hilfe nennt den Befehl", () => {
    expect(haben(["--help"], {}).stdout).toContain("haben eric pruefen [--json]");
  });

  it.skipIf(!mockHome)("mit dem ERiC-Nachbau: alle Proben gelingen, Exit-Code 0", () => {
    const home = ericMitPlugin();
    const r = haben(["eric", "pruefen", "--json"], { ERIC_HOME: home, ELSTER_HERSTELLER_ID: "12345" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: true, ericHome: home, herstellerIdAngenommen: true });
  });
});

describe.skipIf(!mockHome)("haben eric pruefen: Umgebung", PROZESS, () => {
  it.each<Record<string, string>>([{}, { ERIC_HOME: "  " }])(
    "findet ERiC über ERIC_DIR, wenn ERIC_HOME fehlt oder nur Leerzeichen enthält (%j)",
    (ericHome) => {
      const r = haben(["eric", "pruefen", "--json"], { ...ericHome, ERIC_DIR: ericMitPlugin(), ELSTER_HERSTELLER_ID: "12345" });
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout)).toMatchObject({ ok: true });
    },
  );

  it("ERIC_WORKER_COMMAND und ERIC_WORKER_PATH erreichen den Worker", () => {
    const dir = neu("haben-eric-pruefen-worker-");
    const skript = join(dir, "worker.sh");
    writeFileSync(skript, `#!/bin/sh\necho x >> "${dir}/befehl"\nexec "${process.execPath}" --no-env-file "$@"\n`);
    chmodSync(skript, 0o755);
    const stub = join(dir, "stub-worker.ts");
    writeFileSync(stub, `import { writeFileSync } from "node:fs";\nwriteFileSync("${dir}/pfad", "x");\nprocess.exit(1);\n`);
    const umgebung = { ERIC_HOME: ericMitPlugin(), ELSTER_HERSTELLER_ID: "12345" };

    const mitBefehl = haben(["eric", "pruefen", "--json"], { ...umgebung, ERIC_WORKER_COMMAND: `/bin/sh ${skript}` });
    expect(JSON.parse(mitBefehl.stdout)).toMatchObject({ ok: true });
    expect(existsSync(join(dir, "befehl"))).toBe(true);

    const mitPfad = haben(["eric", "pruefen", "--json"], { ...umgebung, ERIC_WORKER_PATH: stub });
    expect(existsSync(join(dir, "pfad"))).toBe(true);
    expect(mitPfad.status).toBe(1);
  });
});

it("--help hinter einem Mehrwortbefehl zeigt die Hilfe mit Exit-Code 0", PROZESS, () => {
  const r = haben(["eric", "senden", "--help"], {});
  expect(r.status).toBe(0);
  expect(r.stdout).toContain("haben eric pruefen [--json]");
});
