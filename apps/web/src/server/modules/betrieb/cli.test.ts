import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));

/** Nur Aufrufe, die vor jeder Datenbank und vor ERiC enden: Argumente und Hilfe */
function haben(args: string[]) {
  const { PATH, HOME, TMPDIR } = process.env;
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", timeout: 30_000, env: { PATH, HOME, TMPDIR } });
}

describe("haben: Argumente der Befehle", () => {
  it.each([
    ["ohne Befehl", []],
    ["unbekannter Befehl", ["nichtda"]],
    ["zu viele Wörter", ["status", "foo"]],
    ["--json bei kennzeichen", ["kennzeichen", "--json"]],
    ["--json bei dateien-aufraeumen", ["dateien-aufraeumen", "--json"]],
    ["--json ohne Befehl", ["--json"]],
    ["--loeschen bei kennzeichen", ["kennzeichen", "--loeschen"]],
    ["--loeschen bei eric pruefen", ["eric", "pruefen", "--loeschen"]],
    ["--help und --json bei kennzeichen", ["kennzeichen", "--help", "--json"]],
    ["--help und --json bei dateien-aufraeumen", ["dateien-aufraeumen", "--help", "--json"]],
    ["--help und --loeschen bei status", ["status", "--help", "--loeschen"]],
    ["zwei Wörter und --help", ["status", "foo", "--help"]],
    ["hilfe mit --json", ["hilfe", "--json"]],
    ["--help mit --json ohne Befehl", ["--help", "--json"]],
  ])("lehnt %s mit Exit-Code 2 und der Hilfe ab", (_, args) => {
    const r = haben(args);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Aufruf: haben status [--json]");
  });

  it("--help zeigt alle Befehle mit Exit-Code 0", () => {
    const r = haben(["--help"]);
    expect(r.status).toBe(0);
    for (const befehl of [
      "haben status [--json]",
      "haben kennzeichen",
      "haben dateien-aufraeumen [--loeschen]",
      "haben eric pruefen [--json]",
      "haben export <verzeichnis> [--jahr JJJJ]",
    ]) {
      expect(r.stdout).toContain(befehl);
    }
  });

  it("hilfe als Befehl zeigt die Hilfe mit Exit-Code 0", () => {
    const r = haben(["hilfe"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("haben dateien-aufraeumen [--loeschen]");
  });

  it("--help hinter dateien-aufraeumen zeigt die Hilfe mit Exit-Code 0", () => {
    const r = haben(["dateien-aufraeumen", "--help"]);
    expect(r.status).toBe(0);
  });
});
