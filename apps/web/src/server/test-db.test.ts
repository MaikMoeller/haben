import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statfsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createRunDir,
  leeren,
  migrateTestDb,
  redirectTempDirs,
  removeAbandonedRunDirs,
  setup,
  setupTestDb,
  testDatabaseUrl,
  workerDocumentsDir,
} from "./test-db.ts";
import { VORLAGE_DATEI } from "./test-db-vorlage.ts";

// Testläufe ließen je Testdatei einen Belegordner in $TMPDIR liegen (zuletzt rund 46.000 Ordner, 25 GB)
describe("Temp-Ordner der Tests", () => {
  it("lenkt tmpdir() der Worker und ihrer Kindprozesse in den Ordner des Laufs", () => {
    expect(basename(tmpdir())).toMatch(/^haben-test-\d+-/);
    const kind = spawnSync(process.execPath, ["-e", "console.log(require('node:os').tmpdir())"], { encoding: "utf8" });
    expect(kind.stdout.trim()).toBe(tmpdir());
  });

  it("lenkt TMPDIR, TMP und TEMP um und stellt sie danach wieder her (Windows liest TEMP, Watch-Neustart)", () => {
    const vorher = { TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP };
    const ziel = mkdtempSync(join(tmpdir(), "umlenken-"));
    const zurueck = redirectTempDirs(ziel);
    try {
      expect([process.env.TMPDIR, process.env.TMP, process.env.TEMP]).toEqual([ziel, ziel, ziel]);
      expect(tmpdir()).toBe(ziel);
    } finally {
      zurueck();
    }
    expect({ TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP }).toEqual(vorher);
  });

  it("legt den Ordner des Laufs an und löscht ihn am Ende samt Inhalt", () => {
    const base = mkdtempSync(join(tmpdir(), "lauf-"));
    const { root, remove } = createRunDir(base);
    expect(root.startsWith(join(base, `haben-test-${process.pid}-`))).toBe(true);
    mkdirSync(join(root, "haben-belege-1", "ab"), { recursive: true });
    writeFileSync(join(root, "haben-belege-1", "ab", "datei"), "x");
    remove();
    expect(readdirSync(base)).toEqual([]);
  });

  // Die Dateiablage ruft für jede neue Datei fsync auf. Auf der Platte des Runners hing das unter der Schreiblast der
  // parallelen Worker bis über das Testlimit von 5 s (sevdesk-export.test.ts, CI auf main am 7.12.2026).
  it.runIf(process.env.CI)("liegt in der CI im Arbeitsspeicher (tmpfs), damit fsync der Dateiablage nicht auf die Platte wartet", () => {
    const TMPFS_MAGIC = 0x01021994;
    expect(statfsSync(tmpdir()).type).toBe(TMPFS_MAGIC);
  });

  it("nimmt je Worker einen Belegordner und leert ihn beim nächsten Aufruf", () => {
    const first = workerDocumentsDir();
    writeFileSync(join(first, "datei"), "x");
    const second = workerDocumentsDir();
    expect(second).toBe(first);
    expect(dirname(second)).toBe(tmpdir());
    expect(readdirSync(second)).toEqual([]);
  });

  it("löscht Ordner abgebrochener Läufe, lässt laufende und fremde Ordner stehen", () => {
    const base = mkdtempSync(join(tmpdir(), "abgebrochen-"));
    const beendet = spawnSync(process.execPath, ["-e", ""]).pid;
    // process.ppid: ein anderer Prozess, der noch läuft (Elternprozess des Workers)
    const bleiben = [`haben-test-${process.pid}-def456`, `haben-test-${process.ppid}-jkl012`, "haben-belege-ghi789"];
    for (const name of [`haben-test-${beendet}-abc123`, ...bleiben]) mkdirSync(join(base, name, "inhalt"), { recursive: true });
    removeAbandonedRunDirs(base);
    expect(existsSync(join(base, `haben-test-${beendet}-abc123`))).toBe(false);
    expect(readdirSync(base).sort()).toEqual(bleiben.sort());
  });
});

describe.skipIf(!testDatabaseUrl)("Worker-Datenbank wiederverwenden (Postgres)", () => {
  const dbOid = async (sql: Awaited<ReturnType<typeof setupTestDb>>) => {
    const [row] = await sql<{ oid: string }[]>`select oid::text as oid from pg_database where datname = current_database()`;
    return row!.oid;
  };

  /** Verstellt die Datenbank des Workers mit `mutate`; die nächste Testdatei muss eine frisch geklonte bekommen */
  const mutateAndVerifyFreshClone = async (
    mutate: (sql: Awaited<ReturnType<typeof setupTestDb>>) => Promise<void>,
    verify: (sql: Awaited<ReturnType<typeof setupTestDb>>) => Promise<void>,
  ) => {
    const a = await setupTestDb();
    let oidVorher: string;
    try {
      oidVorher = await dbOid(a);
      await mutate(a);
    } finally {
      await a.end();
    }
    const b = await setupTestDb();
    try {
      expect(await dbOid(b)).not.toBe(oidVorher);
      await verify(b);
    } finally {
      await b.end();
    }
  };

  it("behält dieselbe Worker-Datenbank (OID), stellt Startzeilen und unbenutzte Sequenzen exakt her und leert per DELETE mit FK-Kaskade", async () => {
    const first = await setupTestDb({ freshDb: true });
    let oid1: string;
    let vorlageAudit: readonly unknown[];
    try {
      expect(process.env.HABEN_TEST_STUB_PDF).toBe("1");
      oid1 = await dbOid(first);
      vorlageAudit =
        await first`select id, actor, table_name, row_id, action, seq, encode(prev_hash, 'hex') as prev, encode(row_hash, 'hex') as hash from audit_log order by id`;
      await first`insert into company (id, name, kontenrahmen) values (1, 'Wegwerf-Firma', 'SKR03')`;
      // Ungebundene Sequenz ohne last_value in der Vorlage hochzählen (TDD-Befund #2)
      const [seq1] = await first<{ v: string }[]>`select nextval('public.documents_extraction_queue_seq')::text as v`;
      expect(seq1!.v).toBe("1");
    } finally {
      await first.end();
    }

    // Zweiter Aufruf: schneller Reset auf derselben Datenbank-OID (kein DROP/CREATE DATABASE)
    const second = await setupTestDb({ echtePdf: true });
    try {
      expect(process.env.HABEN_TEST_STUB_PDF).toBe("");
      expect(await dbOid(second)).toBe(oid1);
      expect(await second`select id from company`).toEqual([]);
      const danachAudit =
        await second`select id, actor, table_name, row_id, action, seq, encode(prev_hash, 'hex') as prev, encode(row_hash, 'hex') as hash from audit_log order by id`;
      expect(danachAudit).toEqual(vorlageAudit);
      // Ungebundene Sequenz muss nach dem Reset wieder bei 1 beginnen
      const [seqReset] = await second<{ v: string }[]>`select nextval('public.documents_extraction_queue_seq')::text as v`;
      expect(seqReset!.v).toBe("1");

      // leeren() mit CASCADE löscht Kind-Tabellen (contact_persons, per Fremdschlüssel) per DELETE ohne neues Relfilenode
      const relfilenodeOf = async (t: string) =>
        (await second<{ n: string }[]>`select relfilenode::text as n from pg_class where oid = ${`public.${t}`}::regclass`)[0]!.n;
      const contactsNode = await relfilenodeOf("contacts");
      await second`insert into contacts (id, name, strasse, plz, ort, land) values ('00000000-0000-4000-8000-000000000001', 'Kunde', 'Str 1', '10115', 'Berlin', 'DE')`;
      await second`insert into contact_persons (contact_id, name, created_by) values ('00000000-0000-4000-8000-000000000001', 'Person', 'test')`;
      expect(await second`select contact_id from contact_persons`).toHaveLength(1);
      // Ohne CASCADE muss Postgres RESTRICT melden (Rückfall auf echtes TRUNCATE)
      await expect(leeren(second)`truncate contacts`).rejects.toThrow(/foreign key/i);
      await leeren(second)`truncate contacts cascade`;
      expect(await second`select id from contacts`).toEqual([]);
      expect(await second`select contact_id from contact_persons`).toEqual([]);
      expect(await relfilenodeOf("contacts")).toBe(contactsNode);

      // RESTART IDENTITY im schnellen DELETE-Pfad setzt die zugehörige Sequenz ohne neues Relfilenode zurück
      const versionsNode = await relfilenodeOf("app_versions");
      const [v1] = await second<{ id: string }[]>`insert into app_versions (version, postgres_version) values ('1.0', '19') returning id::text as id`;
      expect(v1!.id).toBe("1");
      await leeren(second)`truncate app_versions restart identity`;
      expect(await relfilenodeOf("app_versions")).toBe(versionsNode);
      const [v2] = await second<{ id: string }[]>`insert into app_versions (version, postgres_version) values ('1.0', '19') returning id::text as id`;
      expect(v2!.id).toBe("1");
    } finally {
      await second.end();
    }
  }, 30_000);

  it("leert mit der Firma ihren Kleinunternehmer-Verlauf: Der Stand der nächsten gilt auch für frühere Jahre", async () => {
    const sql = await setupTestDb();
    const firma = (kleinunternehmer: boolean) =>
      sql`insert into company (id, name, kontenrahmen, kleinunternehmer) values (1, 'Musterfirma', 'SKR03', ${kleinunternehmer})`;
    try {
      await firma(false);
      await sql.begin(async (tx) => {
        const [buchung] = await tx`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
          values ('2025-06-01', 'Erlös', 'manuell', gen_random_uuid(), 'SKR03') returning id`;
        await tx`insert into journal_lines (entry_id, account, debit, credit) values (${buchung!.id}, '1200', 100, 0), (${buchung!.id}, '8200', 0, 100)`;
        await tx`update journal_entries set locked_at = now() where id = ${buchung!.id}`;
      });
      await leeren(sql)`truncate journal_lines, journal_entries, company cascade`;
      await firma(true);
      // Nur eine Änderung: Vor der ersten gilt ihr Wert, also auch 2025 (packages/core/src/kleinunternehmer-stand.ts)
      expect(await sql`select kleinunternehmer from kleinunternehmer_changes order by id`).toEqual([{ kleinunternehmer: true }]);
    } finally {
      await sql.end();
    }
  }, 30_000);

  it("klont nach Schema-, Default-, Constraint-, Schema-Namensraum- und DB-Parameter-Änderung frisch", async () => {
    await mutateAndVerifyFreshClone(
      async (sql) => {
        await sql`create table _test_db_fremde_tabelle (id int)`;
      },
      async (sql) => {
        const [r] = await sql<{ vorhanden: string | null }[]>`select to_regclass('public._test_db_fremde_tabelle') as vorhanden`;
        expect(r!.vorhanden).toBeNull();
      },
    );

    await mutateAndVerifyFreshClone(
      async (sql) => {
        await sql`alter table company alter column name set default 'kaputt'`;
      },
      async (sql) => {
        const [r] = await sql<
          { def: string | null }[]
        >`select column_default as def from information_schema.columns where table_schema = 'public' and table_name = 'company' and column_name = 'name'`;
        expect(r!.def).not.toContain("kaputt");
      },
    );

    await mutateAndVerifyFreshClone(
      async (sql) => {
        await sql`alter table company add constraint _test_db_chk check (id > 0)`;
      },
      async (sql) => {
        const rows = await sql`select conname from pg_constraint where conname = '_test_db_chk'`;
        expect(rows).toEqual([]);
      },
    );

    await mutateAndVerifyFreshClone(
      async (sql) => {
        await sql`create schema _test_db_fremd`;
      },
      async (sql) => {
        const rows = await sql`select nspname from pg_namespace where nspname = '_test_db_fremd'`;
        expect(rows).toEqual([]);
      },
    );

    await mutateAndVerifyFreshClone(
      async (sql) => {
        const [db] = await sql<{ name: string }[]>`select current_database() as name`;
        await sql.unsafe(`alter database "${db!.name}" set session_replication_role = replica`);
      },
      async (sql) => {
        const [r] = await sql<{ role: string }[]>`select current_setting('session_replication_role') as role`;
        expect(r!.role).toBe("origin");
      },
    );
  }, 60_000);

  // trigger-inventory.test.ts legt public so neu an: Tabellen und Trigger stimmen danach, nur die Rechte fehlen (#3917)
  it("klont nach neu angelegtem Schema public frisch und gibt wieder die Rechte der Vorlage", async () => {
    const rechte = async (sql: Awaited<ReturnType<typeof setupTestDb>>) => {
      const [row] = await sql<{ acl: string | null }[]>`select nspacl::text as acl from pg_namespace where nspname = 'public'`;
      return row!.acl;
    };
    let vorlage: string | null = null;
    await mutateAndVerifyFreshClone(
      async (sql) => {
        vorlage = await rechte(sql);
        await sql`drop schema public cascade`;
        await sql`create schema public`;
        await sql`drop schema drizzle cascade`;
        await migrateTestDb(testDatabaseUrl!);
        expect(await rechte(sql)).not.toBe(vorlage);
      },
      async (sql) => {
        expect(await rechte(sql)).toBe(vorlage);
      },
    );
  }, 120_000);

  it("übernimmt eine vorbereitete vorlage.json über HABEN_TEST_VORLAGE_JSON, ohne die Vorlage neu zu migrieren", async () => {
    const inhalt = readFileSync(join(tmpdir(), VORLAGE_DATEI), "utf8");
    const ablage = mkdtempSync(join(tmpdir(), "vorlage-kopie-"));
    const vorgefertigt = join(ablage, VORLAGE_DATEI);
    writeFileSync(vorgefertigt, inhalt);
    const vorher = process.env.HABEN_TEST_VORLAGE_JSON;
    process.env.HABEN_TEST_VORLAGE_JSON = vorgefertigt;
    let teardown: (() => Promise<void>) | undefined;
    try {
      const start = Date.now();
      teardown = await setup();
      // Eine volle Migration bräuchte > 10 s; das Kopieren von vorlage.json liegt im Millisekundenbereich
      expect(Date.now() - start).toBeLessThan(2000);
      expect(readFileSync(join(tmpdir(), VORLAGE_DATEI), "utf8")).toBe(inhalt);
    } finally {
      await teardown?.();
      if (vorher === undefined) delete process.env.HABEN_TEST_VORLAGE_JSON;
      else process.env.HABEN_TEST_VORLAGE_JSON = vorher;
    }
  });
});
