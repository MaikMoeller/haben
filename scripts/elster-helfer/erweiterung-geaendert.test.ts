import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/*
 * Job erweiterung-geaendert in release.yml: Nur eine fertige Version, die die Erweiterung seit der vorigen fertigen
 * Version geändert hat, geht in die Stores. Der Test führt den echten Schritt aus der Workflow-Datei in einem
 * Git-Repository mit Tags aus.
 */

const GIT_UMGEBUNG = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};

// Liest den echten Block aus der Workflow-Datei, damit der Test nicht gegen eine Kopie läuft
const vergleichSkript = (): string => {
  const zeilen = readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8").split("\n");
  const start = zeilen.findIndex((z) => z.trim() === "- id: vergleich") + 2;
  const einzug = zeilen[start]!.length - zeilen[start]!.trimStart().length;
  const ende = zeilen.findIndex((z, i) => i >= start && z.trim() !== "" && z.length - z.trimStart().length < einzug);
  return zeilen.slice(start, ende).join("\n");
};

const ordner: string[] = [];
afterEach(() => {
  for (const o of ordner.splice(0)) rmSync(o, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: { ...process.env, ...GIT_UMGEBUNG }, stdio: "pipe" });

const commit = (cwd: string, dateien: Record<string, string>, tag?: string) => {
  for (const [pfad, inhalt] of Object.entries(dateien)) {
    mkdirSync(dirname(join(cwd, pfad)), { recursive: true });
    writeFileSync(join(cwd, pfad), inhalt);
  }
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "--allow-empty", "-m", tag ?? "commit");
  if (tag) git(cwd, "tag", tag);
};

/** Tags der Reihe nach, je mit den Dateien, die der Commit dafür ändert; gibt die Ausgabe geaendert für den letzten Tag */
const geaendertFuer = (versionen: [string, Record<string, string>][]): string => {
  const cwd = mkdtempSync(join(tmpdir(), "erweiterung-geaendert-"));
  ordner.push(cwd);
  git(cwd, "init", "-q", "-b", "main");
  for (const [tag, dateien] of versionen) commit(cwd, dateien, tag);
  const aktuell = versionen.at(-1)![0];
  const ausgabe = join(cwd, ".ausgabe");
  writeFileSync(ausgabe, "");
  execFileSync("bash", ["-c", vergleichSkript()], {
    cwd,
    env: { ...process.env, GITHUB_REF_NAME: aktuell, GITHUB_OUTPUT: ausgabe, GITHUB_STEP_SUMMARY: join(cwd, ".summary") },
    stdio: "pipe",
  });
  return /^geaendert=(.*)$/m.exec(readFileSync(ausgabe, "utf8"))?.[1] ?? "";
};

const START: Record<string, string> = {
  "apps/elster-helfer/src/content.ts": "alt\n",
  "apps/elster-helfer/store/README.md": "alt\n",
  "scripts/elster-helfer/paket.ts": "alt\n",
  "scripts/elster-helfer/store-bilder.mjs": "alt\n",
  "apps/web/src/a.ts": "alt\n",
};

describe("erweiterung-geaendert (release.yml)", () => {
  it("lädt die erste fertige Version hoch", () => {
    expect(geaendertFuer([["v0.1.0", START]])).toBe("true");
  });

  it("lädt nicht hoch, wenn sich seit der vorigen fertigen Version nur anderes geändert hat", () => {
    expect(
      geaendertFuer([
        ["v0.1.0", START],
        ["v0.2.0", { "apps/web/src/a.ts": "neu\n" }],
      ]),
    ).toBe("false");
  });

  it("lädt hoch, wenn sich der Code der Erweiterung geändert hat", () => {
    expect(
      geaendertFuer([
        ["v0.1.0", START],
        ["v0.2.0", { "apps/elster-helfer/src/content.ts": "neu\n" }],
      ]),
    ).toBe("true");
  });

  it("zählt Texte und Bilder der Store-Einträge nicht mit", () => {
    expect(
      geaendertFuer([
        ["v0.1.0", START],
        ["v0.2.0", { "apps/elster-helfer/store/README.md": "neu\n" }],
      ]),
    ).toBe("false");
  });

  // Ein Release Candidate ist keine fertige Version: verglichen wird mit v0.1.0, nicht mit v0.2.0-rc.1
  it("vergleicht mit der vorigen fertigen Version, nicht mit einem Release Candidate dazwischen", () => {
    const versionen: [string, Record<string, string>][] = [
      ["v0.1.0", START],
      ["v0.2.0-rc.1", { "apps/elster-helfer/src/content.ts": "neu\n" }],
      ["v0.2.0", { "apps/web/src/a.ts": "neu\n" }],
    ];
    expect(geaendertFuer(versionen)).toBe("true");
  });

  // sort -V: v0.10.0 folgt auf v0.9.0, nicht auf v0.1.0
  it("findet die vorige Version auch über einen Sprung auf zweistellige Nummern", () => {
    const versionen: [string, Record<string, string>][] = [
      ["v0.1.0", START],
      ["v0.9.0", { "apps/elster-helfer/src/content.ts": "neu\n" }],
      ["v0.10.0", { "apps/web/src/a.ts": "neu\n" }],
    ];
    expect(geaendertFuer(versionen)).toBe("false");
  });

  // paket.ts schreibt das Manifest beider Pakete (Version, für Firefox Hintergrund, Kennung, Mindestversion): Eine
  // Änderung dort ändert die Erweiterung, die in die Stores geht, auch wenn apps/elster-helfer gleich bleibt
  it("lädt hoch, wenn sich nur das Packen geändert hat (Manifest für Firefox)", () => {
    expect(
      geaendertFuer([
        ["v0.1.0", START],
        ["v0.2.0", { "scripts/elster-helfer/paket.ts": "neu\n" }],
      ]),
    ).toBe("true");
  });
});
