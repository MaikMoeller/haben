import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CLI = fileURLToPath(new URL("./vollexport-cli.ts", import.meta.url));

/** Nur Aufrufe, die vor jeder Datenbank enden: Argumente und Hilfe */
function habenExport(args: string[]) {
  const { PATH, HOME, TMPDIR } = process.env;
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", timeout: 30_000, env: { PATH, HOME, TMPDIR } });
}

describe("haben export: Argumente", () => {
  it.each([
    ["kein Verzeichnis", []],
    ["ein leeres Verzeichnis", [""]],
    ["zwei Verzeichnisse", ["/export", "/export2"]],
    ["nur ein Jahr", ["--jahr", "2025"]],
    ["--jahr ohne Wert", ["/export", "--jahr"]],
    ["ein leeres Jahr", ["/export", "--jahr="]],
    ["ein Jahr aus Buchstaben", ["/export", "--jahr", "abc"]],
    ["ein Jahr mit Pfad", ["/export", "--jahr", "2025/../.."]],
    ["ein Jahr mit Leerzeichen", ["/export", "--jahr", " 2025"]],
    ["das Jahr null", ["/export", "--jahr", "0000"]],
    ["das Jahr 9999", ["/export", "--jahr", "9999"]],
    ["ein Jahr mit drei Ziffern", ["/export", "--jahr", "202"]],
    ["ein negatives Jahr", ["/export", "--jahr=-2025"]],
    ["ein falsches neben einem richtigen Jahr", ["/export", "--jahr", "2025", "--jahr", "20255"]],
    ["eine unbekannte Option", ["/export", "--json"]],
  ])("lehnt %s mit Exit-Code 2 und der Hilfe ab", (_, args) => {
    const r = habenExport(args);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Aufruf: haben export <verzeichnis> [--jahr JJJJ]");
    expect(r.stdout).toBe("");
  });

  it.each([[["--help"]], [["-h"]], [["/export", "--help"]]])("zeigt mit %j die Hilfe, Exit-Code 0", (args) => {
    const r = habenExport(args);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Aufruf: haben export <verzeichnis> [--jahr JJJJ]");
  });
});
