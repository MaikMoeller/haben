import { execFile, spawnSync } from "node:child_process";
import { mkdir, readFile, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl, workerDocumentsDir } from "../../test-db.ts";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));
const BEFEHL = "dateien-aufraeumen";
const ALT = new Date(Date.now() - 25 * 60 * 60 * 1000);

function haben(...args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", timeout: 20_000 });
}

describe("haben dateien-aufraeumen", () => {
  it("nennt den Löschschalter in der Hilfe", () => {
    const r = haben("--help");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("haben dateien-aufraeumen [--loeschen]");
  });

  it.each([[["status", "--loeschen"]], [["kennzeichen", "--loeschen"]], [[BEFEHL, "--json"]], [[BEFEHL, "--loeschen", "ja"]]])("lehnt %j ab", (args) =>
    expect(haben(...args).status).toBe(2),
  );
});

describe.skipIf(!testDatabaseUrl)("Verwaiste Dateien aufräumen (Postgres)", () => {
  let sql: postgres.Sql;
  let storage: typeof import("../../storage.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    storage = await import("../../storage.ts");
  }, 30_000);

  beforeEach(async () => {
    workerDocumentsDir();
    await leeren(sql)`truncate documents, file_checks cascade`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  async function alt(bytes: Uint8Array) {
    const sha256 = await storage.storeFile(bytes);
    const pfad = join(process.env.DOCUMENTS_DIR!, sha256.slice(0, 2), sha256);
    await utimes(pfad, ALT, ALT);
    return { sha256, pfad };
  }

  it("zeigt eine Vorschau und löscht erst auf Befehl, protokolliert je Datei Hash und Größe", async () => {
    const frei = await alt(Buffer.from("alt"));
    const belegt = await alt(Buffer.from("belegt"));
    await sql`insert into documents (sha256, filename, mime_type, size) values (${belegt.sha256}, 'test.pdf', 'application/pdf', 6)`;
    const rest = `${belegt.pfad}.0123456789ab.tmp`;
    const neu = `${frei.pfad}.010101010101.tmp`;
    await writeFile(rest, "Rest");
    await utimes(rest, ALT, ALT);
    await writeFile(neu, "im Upload");
    const jung = await storage.storeFile(Buffer.from("neu"));
    const fremd = join(process.env.DOCUMENTS_DIR!, "vorlagen");
    await mkdir(fremd);
    await writeFile(join(fremd, "test"), "Vorlage");
    await symlink(belegt.pfad, `${frei.pfad}.333333333333.tmp`);

    const vorschau = haben(BEFEHL);
    expect(vorschau.status, vorschau.stderr).toBe(0);
    expect(vorschau.stdout).toContain(`${frei.sha256} (3 Byte)`);
    expect(vorschau.stdout).toContain(`${belegt.sha256}.0123456789ab.tmp (4 Byte)`);
    expect(vorschau.stdout).toContain("2 Dateien, 7 Byte");
    expect(await readFile(frei.pfad, "utf8")).toBe("alt");
    expect(await readFile(rest, "utf8")).toBe("Rest");
    expect(await sql`select * from file_checks`).toHaveLength(0);

    const lauf = haben(BEFEHL, "--loeschen");
    expect(lauf.status, lauf.stderr).toBe(0);
    expect(lauf.stdout).toContain(`Gelöscht: ${frei.sha256} (3 Byte)`);
    expect(lauf.stdout).toContain(`Gelöscht: ${belegt.sha256}.0123456789ab.tmp (4 Byte)`);
    await expect(readFile(frei.pfad)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(rest)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(neu, "utf8")).toBe("im Upload");
    expect(await readFile(belegt.pfad, "utf8")).toBe("belegt");
    expect(await storage.loadFile(jung)).toEqual(Buffer.from("neu"));
    expect(await readFile(join(fremd, "test"), "utf8")).toBe("Vorlage");
    expect(haben(BEFEHL, "--loeschen").stdout).toContain("0 Dateien, 0 Byte");
  });

  it("bricht schon vor der ersten Löschung ab, wenn eine unbekannte SHA-256-Spalte existiert", async () => {
    const frei = await alt(Buffer.from("alt"));
    const belegt = await alt(Buffer.from("unbekannter Verweis"));
    await sql`create table import_dateien (pdf_sha256 text)`;
    try {
      await sql`insert into import_dateien values (${belegt.sha256})`;
      const r = haben(BEFEHL, "--loeschen");
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("SHA-256");
      expect(await readFile(frei.pfad, "utf8")).toBe("alt");
      expect(await readFile(belegt.pfad, "utf8")).toBe("unbekannter Verweis");
    } finally {
      await sql`drop table import_dateien`;
    }
  });

  /** Die Transaktion hält eine Sperre, bis ein zweiter Prozess sie nachweislich anfordert. */
  async function wartetAuf(tx: postgres.TransactionSql, pid: number) {
    const wartende = () => tx<{ pid: number }[]>`select pid from pg_locks where not granted and ${pid} = any(pg_blocking_pids(pid))`;
    await expect.poll(wartende, { timeout: 5000 }).toHaveLength(1);
    return (await wartende())[0]!.pid;
  }

  it("bricht auch ab, wenn während des Wartens eine unbekannte Dateispalte hinzukommt", async () => {
    const { sha256, pfad } = await alt(Buffer.from("neu verknüpft"));
    let abgelehnt: Promise<void> | undefined;
    try {
      await sql.begin(async (tx) => {
        const [sperre] = await tx`select pg_backend_pid() as pid, pg_advisory_xact_lock(hashtextextended(${`haben-datei:${sha256}`}, 0))`;
        // Die Erwartung hängt vor dem Commit an der Ablehnung: Sie kann schon kommen, bevor der Test weiterläuft
        abgelehnt = expect(promisify(execFile)(process.execPath, [CLI, BEFEHL, "--loeschen"])).rejects.toMatchObject({
          code: 1,
          stderr: expect.stringContaining("SHA-256"),
        });
        await wartetAuf(tx, sperre!.pid);
        await tx`create table import_dateien (pdf_sha256 text)`;
        await tx`insert into import_dateien values (${sha256})`;
      });
      await abgelehnt;
      expect(await readFile(pfad, "utf8")).toBe("neu verknüpft");
    } finally {
      await sql`drop table if exists import_dateien`;
    }
  }, 20_000);

  it("wartet auf die Sperre und prüft das Alter nochmals, wenn sich die Datei inzwischen geändert hat", async () => {
    const { sha256, pfad } = await alt(Buffer.from("alt"));
    let lauf: Promise<unknown> | undefined;
    await sql.begin(async (tx) => {
      const [sperre] = await tx`select pg_backend_pid() as pid, pg_advisory_xact_lock(hashtextextended(${`haben-datei:${sha256}`}, 0))`;
      lauf = promisify(execFile)(process.execPath, [CLI, BEFEHL, "--loeschen"]);
      await wartetAuf(tx, sperre!.pid);
      await utimes(pfad, new Date(), new Date());
    });
    await lauf;
    expect(await readFile(pfad, "utf8")).toBe("alt");
  }, 20_000);

  it.each(["Aufräumen", "Entfernen eines Anhangs"])(
    "schont beim %s einen laufenden Belegupload mit gleichem Inhalt",
    async (fall) => {
      const { removeFiles } = await import("../../datei-entfernen.ts");
      const { uploadDocument } = await import("../belege/index.ts");
      const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 2, 0xff, 0xd9]);
      const { sha256 } = await alt(bytes);
      let upload: Promise<unknown> | undefined;
      let lauf: Promise<unknown> | undefined;
      await sql.begin(async (tx) => {
        // Der Upload erreicht nach dem Speichern der Datei den Audit-Trigger, darf aber noch nicht committen.
        const [sperre] = await tx`select pg_backend_pid() as pid, pg_advisory_xact_lock(hashtext('haben.audit_chain'))`;
        upload = uploadDocument("test", { filename: "test.jpg", bytes });
        const schreiber = await wartetAuf(tx, sperre!.pid);
        if (fall === "Aufräumen") {
          // Auch bei anderem Datenbankstandard muss die Abfrage nach der Sperre den Commit sehen.
          const url = new URL(process.env.DATABASE_URL!);
          url.searchParams.set("default_transaction_isolation", "repeatable read");
          lauf = promisify(execFile)(process.execPath, [CLI, BEFEHL, "--loeschen"], { env: { ...process.env, DATABASE_URL: url.href } });
        } else {
          lauf = removeFiles([sha256]);
        }
        await wartetAuf(tx, schreiber);
      });
      await Promise.all([upload, lauf]);
      expect(await sql`select 1 from documents where sha256 = ${sha256}`).toHaveLength(1);
      expect(await storage.loadFile(sha256)).toEqual(bytes);
    },
    20_000,
  );
});
