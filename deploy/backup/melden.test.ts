import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../apps/web/src/server/test-db.ts";

const SCRIPT = fileURLToPath(new URL("./melden", import.meta.url));
const arbeit = mkdtempSync(join(tmpdir(), "haben-melden-"));
afterAll(() => rmSync(arbeit, { recursive: true, force: true }));

/** Statusdatei im Format 1 des Backup-Images (Speicherstadt/bausteine, images/backup/README.md, „Statusdatei“) */
function statusdatei(inhalt: object) {
  const pfad = join(arbeit, `status-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(pfad, JSON.stringify({ format: 1, enabled: true, updatedAt: "2026-12-07T03:16:02Z", ...inhalt }));
  return pfad;
}

/** melden, wie das Backup-Image es nach jedem Lauf aufruft, mit psql gegen die Testdatenbank */
function melden(datei: string, art: string, optionen: NodeJS.ProcessEnv = {}) {
  const url = new URL(testDatabaseUrl!);
  return spawnSync(SCRIPT, [datei, art], {
    encoding: "utf8",
    env: {
      ...process.env,
      BACKUP_EXPORT: undefined,
      STORAGE_ENCRYPTION_KEY: undefined,
      STORAGE_ENCRYPTION_KEY_FILE: undefined,
      ...optionen,
      PGHOST: url.hostname,
      PGPORT: url.port || "5432",
      PGUSER: decodeURIComponent(url.username),
      PGPASSWORD: decodeURIComponent(url.password),
      PGDATABASE: url.pathname.slice(1),
    },
  });
}

const lauf = { start: "2026-12-07T03:15:00Z", end: "2026-12-07T03:15:40Z", durationSeconds: 40 };

describe.skipIf(!testDatabaseUrl)("Backup-Image meldet jeden Lauf in backup_status (Postgres)", () => {
  let sql: postgres.Sql;

  beforeAll(async () => {
    sql = await setupTestDb();
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await sql`delete from backup_status`;
  });

  it("trägt ein Backup mit Snapshot, Größe, Meldung und Ziel ein", async () => {
    const datei = statusdatei({
      target: "rest:https://backup.example:8000/haben",
      lastRun: { ...lauf, ok: true, sizeBytes: 1234, snapshot: "a1b2c3d4", message: "3 Dateien" },
      lastRestoreCheck: null,
    });
    expect(melden(datei, "backup").status).toBe(0);
    const [row] = await sql`select kind, ok, snapshot, bytes, message, target from backup_status`;
    expect(row).toMatchObject({ kind: "backup", ok: true, snapshot: "a1b2c3d4", message: "3 Dateien", target: "rest:https://backup.example:8000/haben" });
    expect(Number(row?.bytes)).toBe(1234);
  });

  it.each([
    { fall: "nur ein Jahr", anzahl: 1, hinweis: true, optionen: {} },
    { fall: "App gestoppt", anzahl: 0, hinweis: true, optionen: {} },
    { fall: "beide Jahre", anzahl: 2, hinweis: false, optionen: {} },
    { fall: "abgeschaltet", anzahl: 0, hinweis: false, optionen: { BACKUP_EXPORT: "false" } },
    { fall: "verschlüsselt", anzahl: 0, hinweis: false, optionen: { STORAGE_ENCRYPTION_KEY: "test" } },
    { fall: "Schlüsseldatei", anzahl: 0, hinweis: false, optionen: { STORAGE_ENCRYPTION_KEY_FILE: "/run/secrets/storage-key" } },
  ])("Export beim erfolgreichen Backup, $fall", async ({ anzahl, hinweis, optionen }) => {
    const datei = statusdatei({ lastRun: { ...lauf, ok: true, snapshot: "a1b2c3d4", message: "3 Dateien" } });
    const stand = join(arbeit, "stand");
    mkdirSync(stand);
    try {
      for (let i = 0; i < anzahl; i++) writeFileSync(join(stand, `Haben-${2026 - i}.zip`), "ZIP");
      expect(melden(datei, "backup", optionen).status).toBe(0);
      const message = hinweis ? "3 Dateien · Jahresarchive fehlen oder sind unvollständig." : "3 Dateien";
      expect(JSON.parse(readFileSync(datei, "utf8")).lastRun).toMatchObject({ ok: true, message });
      expect(await sql`select ok, message from backup_status`).toEqual([{ ok: true, message }]);
      const { betriebsStatus } = await import("../../apps/web/src/server/modules/betrieb/index.ts");
      const status = await betriebsStatus({ ericHome: null });
      expect(status.backup.state).toBe("ok");
      expect(status.summary.backup.includes("Jahresarchive unvollständig")).toBe(hinweis);
    } finally {
      rmSync(stand, { recursive: true, force: true });
    }
  });

  it("trägt einen Test-Restore aus lastRestoreCheck ein, nicht das Backup", async () => {
    const datei = statusdatei({
      target: "/backups",
      lastRun: { ...lauf, ok: true, sizeBytes: 1, snapshot: "a1b2c3d4", message: "Backup" },
      lastRestoreCheck: { ...lauf, ok: false, snapshot: "a1b2c3d4", message: "Eintrag Nr. 7 fehlt in der laufenden Datenbank." },
    });
    expect(melden(datei, "restore_check").status).toBe(0);
    const rows = await sql`select kind, ok, bytes, message from backup_status`;
    expect(rows).toEqual([{ kind: "restore_check", ok: false, bytes: null, message: "Eintrag Nr. 7 fehlt in der laufenden Datenbank." }]);
  });

  it("trägt einen gescheiterten Lauf ohne Snapshot und Größe ein", async () => {
    const datei = statusdatei({ target: "/backups", lastRun: { ...lauf, ok: false, sizeBytes: null, snapshot: null, message: "Fatal: x" } });
    expect(melden(datei, "backup").status).toBe(0);
    const rows = await sql`select ok, snapshot, bytes, message from backup_status`;
    expect(rows).toEqual([{ ok: false, snapshot: null, bytes: null, message: "Fatal: x" }]);
  });

  it("nimmt Meldungen mit Anführungszeichen und SQL wörtlich", async () => {
    const message = "it's '); DROP TABLE backup_status; -- und :'kind'";
    const datei = statusdatei({ target: "/backups", lastRun: { ...lauf, ok: true, sizeBytes: 1, snapshot: "a1b2c3d4", message } });
    expect(melden(datei, "backup").status).toBe(0);
    const [row] = await sql`select message from backup_status`;
    expect(row?.message).toBe(message);
  });

  it("trägt bei einer App ohne Spalte target weiter ein, nur ohne Ziel", async () => {
    await sql`alter table backup_status drop column target`;
    try {
      const datei = statusdatei({ target: "/backups", lastRun: { ...lauf, ok: true, sizeBytes: 1, snapshot: "a1b2c3d4", message: "ältere App" } });
      expect(melden(datei, "backup").status).toBe(0);
      const [row] = await sql`select message from backup_status`;
      expect(row?.message).toBe("ältere App");
    } finally {
      await sql`alter table backup_status add column target text`;
    }
  });

  it("lehnt eine unbekannte Art des Laufs ab", () => {
    const r = melden(statusdatei({}), "sonstwas");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Unbekannte Art");
  });
});
