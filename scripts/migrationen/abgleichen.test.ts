import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

// Zwei Zweige eines lokalen Repos, echtes Drizzle Kit. Nur der Postgres-Aufruf ist hier durch eine Probe ersetzt.
function beispiel({ aufteilen = false, parallel = true } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "haben-abgleich-"));
  onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));
  const web = join(cwd, "apps/web");
  const db = join(web, "src/server/db");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_ALLOW_PROTOCOL: "file" };
  const git = (...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
  const speichern = (name: string) => {
    git("add", ".");
    git("commit", "-m", name);
  };
  const erzeugen = (name: string, ...args: string[]) =>
    execFileSync("bun", ["--bun", "drizzle-kit", "generate", `--name=${name}`, ...args], { cwd: web, stdio: "pipe" });
  const sql = (tag: string) => join(web, "drizzle", `${tag}.sql`);
  const schema = (spalte: string) =>
    writeFileSync(
      join(db, "schema.ts"),
      `import { pgTable, integer } from "drizzle-orm/pg-core";
export const test = pgTable("test", { id: integer("id"), ${spalte} });
`,
    );
  const lauf = () => spawnSync("bun", [resolve("scripts/migrationen/abgleichen.ts")], { cwd, encoding: "utf8", env: { ...env, TEST_DATABASE_URL: "probe" } });
  git("init", "-b", "main");
  git("config", "user.email", "test@example.org");
  git("config", "user.name", "Test");
  git("config", "commit.gpgSign", "false");
  // Das lokale main steht für das Hauptrepository, außer im Fork-Test.
  git("config", `url.${cwd}.insteadOf`, "https://github.com/Speicherstadt/haben.git");
  mkdirSync(db, { recursive: true });
  symlinkSync(resolve("apps/web/node_modules"), join(web, "node_modules"), "dir");
  symlinkSync(resolve("node_modules"), join(cwd, "node_modules"), "dir");
  writeFileSync(join(cwd, ".gitignore"), "node_modules\n");
  writeFileSync(join(web, "drizzle.config.ts"), 'export default { dialect: "postgresql", schema: "./src/server/db/schema.ts", out: "./drizzle" };');
  writeFileSync(join(db, "trigger-inventory.json"), '{"triggers":[],"functions":[],"defaults":[],"sealedTables":[]}');
  writeFileSync(join(db, "write-trigger-inventory.ts"), 'console.log("Testdatenbank geprüft");');
  schema("");
  erzeugen("start");
  if (aufteilen) {
    mkdirSync(join(cwd, "alt"));
    writeFileSync(join(cwd, "alt/1"), "eins");
    writeFileSync(join(cwd, "alt/2"), "zwei");
  }
  speichern("Basis");
  git("branch", "arbeit");
  if (aufteilen) {
    mkdirSync(join(cwd, "a"));
    mkdirSync(join(cwd, "b"));
    git("mv", "alt/1", "a/");
    git("mv", "alt/2", "b/");
  }
  if (parallel) {
    erzeugen("parallel", "--custom");
    writeFileSync(sql("0001_parallel"), "SELECT 1;");
  }
  speichern("Parallel");
  git("switch", "arbeit");
  if (aufteilen) writeFileSync(join(cwd, "alt/3"), "drei");
  schema('betrag: integer("betrag")');
  erzeugen("betrag");
  erzeugen("trigger", "--custom");
  writeFileSync(sql("0002_trigger"), "-- wichtig\nSELECT 2;\n");
  writeFileSync(join(db, "beispiel.test.ts"), 'const tag = "0001_betrag";');
  speichern("Eigene Migrationen");
  return { git, speichern, sql, lauf, db, schema, erzeugen, cwd };
}

describe("Zielstand von db:reconcile", () => {
  it("gleicht bei veraltetem Fork und lokalem main mit dem Hauptrepository ab und lässt beide unverändert", () => {
    const { git, lauf, cwd } = beispiel();
    const fork = git("rev-parse", "main^");
    const hauptrepository = join(cwd, ".git/haupt.git");
    git("clone", "--bare", "-c", "user.name=Test", "-c", "user.email=test@example.org", ".", hauptrepository);
    // Der letzte Commit muss tatsächlich geladen werden, er fehlt im lokalen Objektspeicher.
    const main = git("-C", hauptrepository, "commit-tree", "main^{tree}", "-p", "main", "-m", "Nur im Hauptrepository");
    git("-C", hauptrepository, "update-ref", "refs/heads/main", main);
    expect(() => git("cat-file", "-e", main)).toThrow();
    git("config", "--rename-section", `url.${cwd}`, `url.${hauptrepository}`);
    git("branch", "-f", "main", fork);
    git("init", "--bare", ".git/fork.git");
    git("remote", "add", "origin", ".git/fork.git");
    git("push", "origin", `${fork}:refs/heads/main`);
    git("fetch", "origin", "main");
    // Ein schon belegter symbolischer Verweis darf den Abruf nicht in den Fork umlenken.
    git("symbolic-ref", "refs/haben/main", "refs/remotes/origin/main");
    const verweise = git("show-ref");
    const ergebnis = lauf();
    expect(ergebnis.status, ergebnis.stderr).toBe(0);
    expect(ergebnis.stdout).toContain("0001_betrag → 0002_betrag");
    expect(ergebnis.stdout).toContain(main);
    expect(ergebnis.stdout).toContain("git diff --cached MERGE_HEAD");
    expect(git("rev-parse", "MERGE_HEAD")).toBe(main);
    expect(git("rev-parse", "main")).toBe(fork);
    expect(git("rev-parse", "origin/main")).toBe(fork);
    expect(git("rev-parse", "FETCH_HEAD")).toBe(fork);
    expect(git("remote", "get-url", "origin")).toBe(".git/fork.git");
    expect(git("show-ref")).toBe(verweise);
  }, 60_000);

  it("nennt ohne origin den enthaltenen Commit und verwendet ihn bei fehlgeschlagenem Abruf nicht erneut", () => {
    const { git, lauf } = beispiel();
    git("switch", "-c", "aktuell", "main");
    const aktuell = lauf();
    expect(aktuell.status, aktuell.stderr).toBe(0);
    expect(aktuell.stdout).toContain(git("rev-parse", "main"));
    expect(aktuell.stdout).toContain("bereits");
    git("branch", "-m", "main", "nicht-verfuegbar");
    const fehler = lauf();
    expect(fehler.status).not.toBe(0);
    expect(fehler.stderr).toContain("main von Speicherstadt/haben wurde nicht gefunden");
    expect(fehler.stdout).not.toContain("bereits");
    expect(git("status", "--porcelain")).toBe("");
  }, 60_000);

  it("beginnt keinen Merge, wenn sich main im Hauptrepository während der Probe ändert", () => {
    const { git, lauf, db, speichern, cwd } = beispiel();
    const naechster = git("commit-tree", "main^{tree}", "-p", "main", "-m", "Nächster Merge");
    writeFileSync(
      join(db, "write-trigger-inventory.ts"),
      `import { execFileSync } from "node:child_process";
execFileSync("git", ["-C", ${JSON.stringify(cwd)}, "update-ref", "refs/heads/main", "${naechster}"]);
`,
    );
    speichern("Zielstand während der Probe ändern");
    const ergebnis = lauf();
    expect(ergebnis.status).not.toBe(0);
    expect(ergebnis.stderr).toContain("während der Prüfung geändert");
    expect(git("status", "--porcelain")).toBe("");
    expect(() => git("rev-parse", "--verify", "MERGE_HEAD")).toThrow();
  }, 60_000);
});

describe("db:reconcile", () => {
  it("löst Journal und Snapshot, bewahrt SQL und lässt einen abbrechbaren Merge ohne Commit stehen", () => {
    const { git, sql, lauf } = beispiel();
    const kopf = git("rev-parse", "HEAD");
    const vorher = readFileSync(sql("0001_betrag"));
    const ergebnis = lauf();
    expect(ergebnis.status, ergebnis.stderr).toBe(0);
    expect(ergebnis.stdout).toContain("0001_betrag → 0002_betrag");
    expect(ergebnis.stdout).toContain("Testdatenbank geprüft");
    expect(ergebnis.stdout).toContain("apps/web/src/server/db/beispiel.test.ts");
    expect(git("rev-parse", "HEAD")).toBe(kopf);
    expect(git("rev-parse", "MERGE_HEAD")).toBe(git("rev-parse", "main"));
    expect(git("ls-files", "-u")).toBe("");
    expect(git("diff", "--name-only")).toBe("");
    expect(readFileSync(sql("0001_parallel"), "utf8")).toBe("SELECT 1;");
    expect(readFileSync(sql("0002_betrag"))).toEqual(vorher);
    expect(readFileSync(sql("0003_trigger"), "utf8")).toBe("-- wichtig\nSELECT 2;\n");
    git("merge", "--abort");
    expect(git("status", "--porcelain")).toBe("");
  }, 60_000);

  it("setzt reines Custom-SQL hinter die Schemaänderung von main und prüft das Schema mit", () => {
    const { git, sql, lauf } = beispiel();
    git("branch", "-m", "main", "nur-sql");
    git("branch", "-m", "main");
    expect(lauf().stderr).toContain("PR-Branch");
    git("switch", "nur-sql");
    const ergebnis = lauf();
    expect(ergebnis.status, ergebnis.stderr).toBe(0);
    expect(readFileSync(sql("0003_parallel"), "utf8")).toBe("SELECT 1;");
    git("commit", "-m", "Merge");
    expect(lauf().stdout).toContain("enthält diesen Stand bereits");
    expect(git("status", "--porcelain")).toBe("");
  }, 60_000);

  it.each([false, true])(
    "stoppt bei geteiltem Verzeichnis auch ohne Dateikonflikt (parallele Migration: %s)",
    (parallel) => {
      const { git, lauf } = beispiel({ aufteilen: true, parallel });
      const ergebnis = lauf();
      expect(ergebnis.status).not.toBe(0);
      expect(ergebnis.stderr).toContain("Konflikt");
      expect(git("status", "--porcelain")).toBe("");
      expect(() => git("rev-parse", "--verify", "MERGE_HEAD")).toThrow();
    },
    60_000,
  );

  it("beginnt bei einem Fehler der Testmigration oder einem Konflikt im Schema keinen Merge", () => {
    const { git, speichern, db, schema, lauf } = beispiel();
    writeFileSync(join(db, "write-trigger-inventory.ts"), 'throw new Error("Migration fehlgeschlagen");');
    speichern("Fehler im Datenbanklauf");
    expect(lauf().stderr).toContain("Migration fehlgeschlagen");
    expect(git("status", "--porcelain")).toBe("");
    git("switch", "main");
    schema('betrag: integer("preis")');
    speichern("Konkurrierende Änderung");
    git("switch", "arbeit");
    expect(lauf().stderr).toContain("Konflikt in apps/web/src/server/db/schema.ts");
    expect(git("status", "--porcelain")).toBe("");
    expect(() => git("rev-parse", "--verify", "MERGE_HEAD")).toThrow();
  }, 60_000);

  it("fasst mehrere Schema-Schritte auch mit SQL dazwischen nicht zusammen", () => {
    const { git, speichern, schema, erzeugen, lauf } = beispiel();
    schema('betrag: integer("betrag"), bezahlt: integer("bezahlt")');
    erzeugen("bezahlt");
    speichern("Zweiter Schema-Schritt");
    expect(lauf().stderr).toContain("Mehrere Schema-Schritte");
    expect(git("status", "--porcelain")).toBe("");
  }, 60_000);

  it("lässt lokale Arbeit, geänderte Historie und manuell ergänztes Schema-SQL unberührt", () => {
    const { git, speichern, sql, lauf } = beispiel();
    writeFileSync(sql("0001_betrag"), "SELECT 3;");
    expect(lauf().stderr).toContain("Arbeitsverzeichnis");
    expect(readFileSync(sql("0001_betrag"), "utf8")).toBe("SELECT 3;");
    speichern("Ergänzung");
    expect(lauf().stderr).toContain("0001_betrag.sql");
    expect(git("status", "--porcelain")).toBe("");
    writeFileSync(sql("0000_start"), "SELECT 4;");
    speichern("Alte Migration verändert");
    expect(lauf().stderr).toContain("0000_start.sql");
    expect(git("status", "--porcelain")).toBe("");
  }, 60_000);
});

describe("Arbeitsstand und SQL im Index", () => {
  it("bricht ab, wenn Git beim Umnummerieren Zeilenenden im SQL ändert", () => {
    const { git, speichern, sql, lauf } = beispiel();
    git("config", "core.autocrlf", "false");
    writeFileSync(sql("0002_trigger"), "-- wichtig\r\nSELECT 2;\r\n");
    speichern("Custom-SQL mit CRLF");
    git("config", "core.autocrlf", "input");
    expect(git("status", "--porcelain")).toBe("");
    const ergebnis = lauf();
    expect(ergebnis.status, ergebnis.stderr).not.toBe(0);
    expect(ergebnis.stderr).toContain("0002_trigger.sql");
    expect(() => git("rev-parse", "--verify", "MERGE_HEAD")).toThrow();
    expect(git("status", "--porcelain")).toBe("");
  }, 60_000);

  it("bricht vor dem Merge ab, wenn Git erst beim Auschecken die Zeilenenden des SQL ändert", () => {
    const { git, sql, lauf } = beispiel();
    const vorher = readFileSync(sql("0002_trigger"));
    git("config", "core.autocrlf", "true");
    expect(git("status", "--porcelain")).toBe("");
    const ergebnis = lauf();
    expect(ergebnis.status, ergebnis.stderr).not.toBe(0);
    expect(ergebnis.stderr).toContain("Git-Filter");
    expect(readFileSync(sql("0002_trigger"))).toEqual(vorher);
    expect(() => git("rev-parse", "--verify", "MERGE_HEAD")).toThrow();
    expect(git("status", "--porcelain")).toBe("");
  }, 60_000);

  it("bricht schon bei durch Git normalisierten lokalen Zeilenenden ab", () => {
    const { git, sql, lauf } = beispiel();
    git("config", "core.autocrlf", "input");
    const lokal = "-- wichtig\r\nSELECT 2;\r\n";
    writeFileSync(sql("0002_trigger"), lokal);
    git("add", "apps/web/drizzle/0002_trigger.sql");
    expect(git("status", "--porcelain")).toBe("");
    const ergebnis = lauf();
    expect(ergebnis.status, ergebnis.stderr).not.toBe(0);
    expect(ergebnis.stderr).toContain("0002_trigger.sql");
    expect(readFileSync(sql("0002_trigger"), "utf8")).toBe(lokal);
    expect(() => git("rev-parse", "--verify", "MERGE_HEAD")).toThrow();
  }, 60_000);

  it.each(["--assume-unchanged", "--skip-worktree"])(
    "schützt von Git ausgeblendete lokale Änderungen bei %s",
    (option) => {
      const { git, sql, lauf } = beispiel();
      git("update-index", option, "apps/web/drizzle/0000_start.sql");
      const lokal = "-- lokale Arbeit\nSELECT 3;\n";
      writeFileSync(sql("0000_start"), lokal);
      expect(git("status", "--porcelain")).toBe("");
      const ergebnis = lauf();
      expect(readFileSync(sql("0000_start"), "utf8")).toBe(lokal);
      expect(ergebnis.status, ergebnis.stderr).not.toBe(0);
      expect(ergebnis.stderr).toContain("0000_start.sql");
      expect(() => git("rev-parse", "--verify", "MERGE_HEAD")).toThrow();
    },
    60_000,
  );
});
