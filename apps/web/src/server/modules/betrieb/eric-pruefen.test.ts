import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { kalenderjahr } from "@haben/core";
import { afterAll, describe, expect, it } from "vitest";
import { compileMockEric } from "../../../../../../packages/elster/test-fixtures/mock-eric.ts";
import { today } from "../../today.ts";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));
const leer = mkdtempSync(join(tmpdir(), "haben-eric-pruefen-cli-"));
const mockHome = compileMockEric(45);
afterAll(() => {
  for (const dir of [leer, mockHome]) if (dir) rmSync(dir, { recursive: true, force: true });
});

/** Ohne Datenbank und ohne Schlüssel der App: Der Befehl darf beides nicht brauchen */
function haben(args: string[], umgebung: Record<string, string>) {
  const { PATH, HOME, TMPDIR } = process.env;
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    timeout: 30_000,
    env: { PATH, HOME, TMPDIR, ERIC_DIR: leer, ...umgebung },
  });
}

describe("haben eric pruefen", () => {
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
    const home = mkdtempSync(join(tmpdir(), "haben-eric-pruefen-cli-eric-"));
    cpSync(mockHome!, home, { recursive: true });
    mkdirSync(join(home, "lib/plugins"));
    writeFileSync(join(home, "lib/plugins", `libcheckUStVA_${kalenderjahr(today())}.so`), "");
    try {
      const r = haben(["eric", "pruefen", "--json"], { ERIC_HOME: home, ELSTER_HERSTELLER_ID: "12345" });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout)).toMatchObject({ ok: true, ericHome: home, herstellerIdAngenommen: true });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
