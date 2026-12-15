import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { anhang, BESTAND, DRIZZLE, type Eintrag, JOURNAL, journal, schritte, sollbestand } from "./regel.ts";

function ausfuehren(programm: string, args: string[], { cwd = ".", env = process.env, einsErlaubt = false } = {}) {
  const lauf = spawnSync(programm, args, { cwd, env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  if (lauf.error) throw lauf.error;
  if (lauf.status !== 0 && !(einsErlaubt && lauf.status === 1)) throw new Error(`${programm} ${args.join(" ")}: ${lauf.stderr || lauf.stdout}`);
  // Drizzle Kit kann Ladefehler des Schemas mit Exitcode 0 auf stderr ausgeben.
  if (args.includes("drizzle-kit") && lauf.stderr) throw new Error(lauf.stderr);
  return lauf;
}

const befehl = (...args: Parameters<typeof ausfuehren>) => ausfuehren(...args).stdout;
const git = (...args: string[]) => befehl("git", args).trimEnd();
const lesen = (ref: string) => (pfad: string) => befehl("git", ["show", `${ref}:${pfad}`]);
const diff = (von: string, bis: string) => git("diff", "--no-renames", "--name-status", von, bis, "--", DRIZZLE);
const ERZEUGTE_PFADE = [DRIZZLE, BESTAND];

function arbeitsstand() {
  const branch = git("branch", "--show-current");
  if (!branch || branch === "main" || branch.startsWith("release/")) throw new Error("Bitte auf dem PR-Branch aufrufen");
  if (
    git("rev-parse", "--show-prefix") ||
    git("status", "--porcelain", "--untracked-files=all") ||
    git("ls-files", "-oi", "--exclude-standard", "--", ...ERZEUGTE_PFADE)
  )
    throw new Error("Bitte im sauberen Arbeitsverzeichnis des Projekts aufrufen (auch unversionierte Migrationen prüfen)");
  // git status übersieht lokale Änderungen bei assume-unchanged (Kleinbuchstabe) und skip-worktree (S).
  const verdeckt = git("ls-files", "-v", "-z", "--", ...ERZEUGTE_PFADE)
    .split("\0")
    .find((zeile) => /^[a-zS] /.test(zeile));
  if (verdeckt) throw new Error(`Bitte zuerst assume-unchanged oder skip-worktree für ${verdeckt.slice(2)} aufheben und lokale Änderungen prüfen.`);
  for (const datei of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer"]) {
    if (existsSync(git("rev-parse", "--git-path", datei))) throw new Error(`Laufenden Git-Vorgang zuerst abschließen: ${datei}`);
  }
  return { branch, kopf: git("rev-parse", "HEAD") };
}

function konfliktPruefen(pfade: string[]) {
  for (const pfad of pfade) {
    if (pfad && pfad !== BESTAND && pfad !== JOURNAL && !/^apps\/web\/drizzle\/meta\/\d{4}_snapshot\.json$/.test(pfad))
      throw new Error(`Konflikt in ${pfad} bitte von Hand lösen`);
  }
}

// Bei unklarer Verzeichnisumbenennung kann Git einen Konflikt ohne einzelne Konfliktdatei melden.
// Mit -z folgt auf die leere Trennzeile je Meldung die Anzahl der Pfade, die Pfade, der stabile Typ und der Text.
// https://git-scm.com/docs/git-merge-tree#_informational_messages
function mergeBaum(kopf: string, main: string) {
  const { stdout, status } = ausfuehren("git", ["merge-tree", "--write-tree", "--name-only", "--messages", "-z", kopf, main], { einsErlaubt: true });
  const [baum, ...felder] = stdout.split("\0");
  if (!baum) throw new Error("Git konnte keinen gemeinsamen Stand ermitteln");
  if (status === 0) return baum;
  const ende = felder.indexOf("");
  if (ende < 1) throw new Error("Git meldet einen Konflikt ohne Konfliktdatei. Bitte manuell prüfen.");
  const konflikte = felder.slice(0, ende);
  konfliktPruefen(konflikte);
  const meldungen = felder.slice(ende + 1);
  while (meldungen.length > 1) {
    const anzahl = Number(meldungen.shift());
    if (!Number.isSafeInteger(anzahl) || anzahl < 0 || anzahl + 2 > meldungen.length) throw new Error("Unlesbare Konfliktmeldung von Git");
    const pfade = meldungen.splice(0, anzahl);
    const [typ, text] = meldungen.splice(0, 2);
    if (typ === "Auto-merging") continue;
    if (typ !== "CONFLICT (contents)" || pfade.length !== 1 || !konflikte.includes(pfade[0]!)) throw new Error(`Konflikt bitte von Hand lösen: ${text}`);
  }
  return baum;
}

// Git berechnet den Merge, ohne Arbeitsverzeichnis oder Index anzufassen. Ein eigener Index hält das Ergebnis
// für die Probe und liefert am Ende genau den geprüften Baum für git restore.
function probe(ordner: string, kopf: string, main: string) {
  const baum = mergeBaum(kopf, main);
  const ziel = join(ordner, "probe");
  mkdirSync(ziel);
  const env = { ...process.env, GIT_DIR: git("rev-parse", "--absolute-git-dir"), GIT_INDEX_FILE: join(ordner, "index"), GIT_WORK_TREE: ziel };
  const index = (...args: string[]) => befehl("git", args, { env, cwd: ziel }).trimEnd();
  index("read-tree", baum);
  index("restore", "--source", main, "--staged", "--", ...ERZEUGTE_PFADE);
  index("checkout-index", "--all");
  // Buns isolierter Linker hält die Pakete in node_modules/.bun. Die relativen Links zu @haben/*
  // müssen dagegen auf den zusammengeführten Quelltext zeigen, auch bei Änderungen in @haben/core.
  symlinkSync(resolve("node_modules"), join(ziel, "node_modules"), "dir");
  const pakete = existsSync(join(ziel, "packages")) ? readdirSync(join(ziel, "packages")).map((name) => `packages/${name}`) : [];
  for (const pfad of ["apps/web", ...pakete]) {
    const module = join(pfad, "node_modules");
    if (existsSync(module)) cpSync(module, join(ziel, module), { recursive: true, verbatimSymlinks: true });
  }
  return {
    ziel,
    sichern: (sqlPfade: string[]) => {
      index("add", "--", ...ERZEUGTE_PFADE);
      // Erst beim Auschecken können Git-Filter weitere Änderungen vornehmen. Ein leeres Ziel erzwingt die Ausgabe.
      index("checkout-index", "--prefix=../ausgabe/", "--", ...sqlPfade);
      return index("write-tree");
    },
  };
}

function erzeugen(ziel: string, kopf: string, vorher: Eintrag[], plan: ReturnType<typeof schritte>) {
  const datei = (pfad: string) => readFileSync(join(ziel, pfad), "utf8");
  const generate = (name: string, custom = false) =>
    befehl(process.execPath, ["--bun", "drizzle-kit", "generate", `--name=${name}`, ...(custom ? ["--custom"] : [])], { cwd: join(ziel, "apps/web") });
  const sql = plan.map((schritt, i) => {
    const ausgabe = generate(schritt.name, schritt.custom);
    const neu = journal(datei)[vorher.length + i];
    if (!neu || neu.tag.slice(5) !== schritt.name || neu.breakpoints !== schritt.breakpoints)
      throw new Error(`Drizzle konnte ${schritt.tag}.sql nicht eindeutig erzeugen. Bitte manuell prüfen.\n${ausgabe.slice(-400)}`);
    const alt = `${DRIZZLE}/${schritt.tag}.sql`;
    const pfad = join(ziel, DRIZZLE, `${neu.tag}.sql`);
    const blob = git("rev-parse", `${kopf}:${alt}`);
    if (git("hash-object", "--no-filters", "--", alt) !== blob) throw new Error(`Lokales SQL in ${alt} weicht vom Commit ab. Bitte Git-Filter prüfen.`);
    if (schritt.custom) copyFileSync(alt, pfad);
    if (!readFileSync(alt).equals(readFileSync(pfad))) throw new Error(`Abweichendes SQL in ${alt}. Bitte manuell prüfen.`);
    return { alt: schritt.tag, neu: neu.tag, blob };
  });
  // Ohne Schema-Schritt könnte eine versehentlich fehlende Migration sonst unbemerkt bleiben.
  if (plan.every((s) => s.custom) && !generate("schema_kontrolle").includes("No schema changes"))
    throw new Error("Drizzle konnte das unveränderte Schema nicht bestätigen. Bitte manuell prüfen.");
  const neu = journal(datei);
  if (neu.length !== vorher.length + plan.length) throw new Error("Unerwartete Schemaänderung. Bitte Migrationen manuell prüfen.");
  schritte(datei, vorher.at(-1)!, neu.slice(vorher.length));
  return { datei, sql };
}

function vorbereiten(ordner: string, basis: string, main: string, kopf: string) {
  const start = journal(lesen(basis));
  const zielstand = journal(lesen(main));
  const parallel = anhang(start, zielstand, diff(basis, main));
  const eigene = anhang(start, journal(lesen(kopf)), diff(basis, kopf));
  if (!eigene.length) throw new Error("Keine eigenen Migrationen gefunden");
  const plan = schritte(lesen(kopf), start.at(-1)!, eigene);
  if (plan.filter((s) => !s.custom).length > 1) throw new Error("Mehrere Schema-Schritte bitte in der ursprünglichen Reihenfolge manuell prüfen");
  for (const { name } of plan) {
    if (parallel.some(({ tag }) => tag.slice(5) === name)) throw new Error(`Migration ${name} gibt es auch auf main. Bitte manuell prüfen.`);
  }
  const pruefen = sollbestand(lesen(basis), lesen(main), lesen(kopf));
  const { ziel, sichern } = probe(ordner, kopf, main);
  const { datei, sql } = erzeugen(ziel, kopf, zielstand, plan);
  console.log(befehl(process.execPath, ["apps/web/src/server/db/write-trigger-inventory.ts"], { cwd: ziel }).trim());
  pruefen(datei);
  const baum = sichern(sql.map(({ neu }) => `${DRIZZLE}/${neu}.sql`));
  anhang(zielstand, journal(lesen(baum)), diff(main, baum));
  // Git kann beim Einchecken der umnummerierten Datei etwa CRLF in LF umwandeln.
  for (const { alt, neu, blob } of sql) {
    const pfad = `${DRIZZLE}/${neu}.sql`;
    if (git("rev-parse", `${baum}:${pfad}`) !== blob || git("hash-object", "--no-filters", "--", join(ordner, "ausgabe", pfad)) !== blob)
      throw new Error(`Git verändert ${alt}.sql beim Umnummerieren. Bitte Git-Filter prüfen.`);
    console.log(`${alt} → ${neu} (SQL unverändert)`);
  }
  if (parallel.length) {
    const muster = eigene.flatMap(({ tag }) => ["-e", tag]);
    const treffer = befehl("git", ["grep", "-l", "-F", ...muster, baum, "--", "*.ts", "*.md"], { einsErlaubt: true });
    if (treffer) console.log(`Verweise auf die bisherigen Namen prüfen:\n${treffer.replaceAll(`${baum}:`, "").trim()}`);
  }
  return baum;
}

function uebernehmen(main: string, baum: string) {
  befehl("git", ["-c", "rerere.enabled=false", "merge", "--no-commit", "--no-ff", "--no-autostash", "--no-overwrite-ignore", main], { einsErlaubt: true });
  if (git("rev-parse", "MERGE_HEAD") !== main) throw new Error("Unerwarteter Merge-Stand");
  konfliktPruefen(git("diff", "--name-only", "--diff-filter=U", "-z").split("\0"));
  git("restore", "--source", baum, "--staged", "--worktree", "--", ...ERZEUGTE_PFADE);
  if (git("write-tree") !== baum) throw new Error("Merge weicht von der Probe ab. Bitte prüfen oder mit git merge --abort zurücknehmen.");
  console.log("Merge vorbereitet. Eigene Änderungen mit git diff --cached MERGE_HEAD prüfen und testen. Zurück mit git merge --abort.");
}

const HAUPTREPOSITORY = "https://github.com/Speicherstadt/haben.git";

function zielstand() {
  const refs = git("ls-remote", "--refs", HAUPTREPOSITORY, "refs/heads/main");
  const commit = refs.match(/^([0-9a-f]+)\trefs\/heads\/main$/m)?.[1];
  if (!commit) throw new Error("main von Speicherstadt/haben wurde nicht gefunden.");
  return commit;
}

function abgleichen() {
  const { branch, kopf } = arbeitsstand();
  const main = zielstand();
  // Nur den angekündigten Commit laden. Ein lokaler Zielverweis könnte auf einen anderen Branch zeigen.
  git("fetch", "--no-tags", "--no-write-fetch-head", HAUPTREPOSITORY, main);
  console.log(`Abgleich mit Speicherstadt/haben (main): ${main}`);
  const basis = git("merge-base", "--all", main, kopf);
  if (basis.includes("\n")) throw new Error("Mehrere gemeinsame Vorfahren. Bitte manuell prüfen.");
  if (basis === main) return console.log("Der Branch enthält diesen Stand bereits.");
  if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL für die frische Testdatenbank fehlt");
  const ordner = mkdtempSync(join(tmpdir(), "haben-migrationen-"));
  try {
    const baum = vorbereiten(ordner, basis, main, kopf);
    const ziel = zielstand();
    const jetzt = arbeitsstand();
    if (jetzt.kopf !== kopf || jetzt.branch !== branch || ziel !== main)
      throw new Error("PR-Branch oder main von Speicherstadt/haben hat sich während der Prüfung geändert. Bitte nochmals starten.");
    uebernehmen(main, baum);
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

try {
  abgleichen();
} catch (fehler) {
  console.error(fehler instanceof Error ? fehler.message : fehler);
  process.exitCode = 1;
}
