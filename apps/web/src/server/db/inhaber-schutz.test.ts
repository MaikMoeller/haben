import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testClient } from "../test-db-client.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../test-db.ts";

/*
 * Mehrere Inhaber (#3937) an der App vorbei, direkt gegen die Trigger: Ein aktiver Inhaber bleibt immer, und einen weiteren
 * gibt es nur über eine Einladung. Zwei echte Verbindungen zeigen, dass das auch bei gleichzeitigen Aufrufen gilt.
 */
describe.skipIf(!testDatabaseUrl)("Schutz des letzten Inhabers (Postgres)", () => {
  let sql: postgres.Sql;
  let zweite: postgres.Sql;

  beforeAll(async () => {
    sql = await setupTestDb();
    zweite = testClient(testDatabaseUrl!);
  }, 30_000);
  afterAll(async () => {
    await zweite?.end();
    await sql?.end();
  });

  const eingeladen = (email: string) => sql`insert into invitations (token_hash, role, label, created_by, expires_at, accepted_at, accepted_email)
    values (${email}, 'inhaber', 'Einladung', 'a', now() + interval '1 day', now(), ${email})`;
  const anlegen = (client: postgres.Sql | postgres.TransactionSql, id: string) =>
    client`insert into "user" (id, name, email, role) values (${id}, ${id}, ${`${id}@example.de`}, 'inhaber')`;
  const aktive = async () => (await sql`select id from "user" where role = 'inhaber' and locked_at is null order by id`).map((row) => row.id as string);

  /** Inhaber a und b, dazu eine Kanzlei, die nie als Inhaber zählt */
  beforeEach(async () => {
    await leeren(sql)`truncate "user", invitations cascade`;
    await anlegen(sql, "a");
    await eingeladen("b@example.de");
    await anlegen(sql, "b");
    await sql`insert into "user" (id, name, email) values ('kanzlei', 'Kanzlei', 'kanzlei@example.de')`;
  });

  const AENDERUNG = {
    sperren: (client: postgres.Sql | postgres.TransactionSql, id: string) => client`update "user" set locked_at = now() where id = ${id}`,
    entfernen: (client: postgres.Sql | postgres.TransactionSql, id: string) => client`delete from "user" where id = ${id}`,
  };
  const LETZTER = /letzte aktive Inhaber/;

  it.each(["sperren", "entfernen"] as const)("%s geht, solange ein anderer Inhaber aktiv ist, beim letzten nicht", async (aenderung) => {
    await AENDERUNG[aenderung](sql, "a");
    await expect(AENDERUNG.sperren(sql, "b")).rejects.toThrow(LETZTER);
    await expect(AENDERUNG.entfernen(sql, "b")).rejects.toThrow(LETZTER);
    expect(await aktive()).toEqual(["b"]);
  });

  it("ein gesperrter Inhaber lässt sich entfernen und wieder freigeben, zählt aber nicht als aktiver", async () => {
    await AENDERUNG.sperren(sql, "a");
    await sql`update "user" set locked_at = null where id = 'a'`;
    expect(await aktive()).toEqual(["a", "b"]);
    await AENDERUNG.sperren(sql, "a");
    await AENDERUNG.entfernen(sql, "a");
    expect(await aktive()).toEqual(["b"]);
  });

  it("eine Anweisung über alle Konten lässt keinen halben Stand zurück", async () => {
    await expect(sql`update "user" set locked_at = now()`).rejects.toThrow(LETZTER);
    await expect(sql`delete from "user"`).rejects.toThrow(LETZTER);
    expect(await aktive()).toEqual(["a", "b"]);
  });

  /** Wartet, bis die zweite Verbindung an einer Sperre hängt */
  async function wartetAufSperre(pid: number) {
    await expect
      .poll(async () => (await sql`select wait_event_type from pg_stat_activity where pid = ${pid}`)[0]?.wait_event_type, { timeout: 5_000 })
      .toBe("Lock");
  }

  it.each([
    ["sperren", "sperren"],
    ["sperren", "entfernen"],
    ["entfernen", "sperren"],
    ["entfernen", "entfernen"],
  ] as const)("gleichzeitig a %s und b %s: nur eins von beiden gelingt", async (erste, andere) => {
    const [{ pid }] = (await zweite`select pg_backend_pid() as pid`) as unknown as [{ pid: number }];
    let zweiter: Promise<unknown> | undefined;
    await sql.begin(async (tx) => {
      await AENDERUNG[erste](tx, "a");
      zweiter = zweite.begin(async (tx2) => {
        // Beim Start der zweiten Transaktion ist a für sie noch aktiv
        expect(await tx2`select 1 from "user" where id = 'a' and locked_at is null`).toHaveLength(1);
        await AENDERUNG[andere](tx2, "b");
      });
      zweiter.catch(() => {});
      await wartetAufSperre(pid);
    });
    await expect(zweiter).rejects.toThrow(LETZTER);
    expect(await aktive()).toEqual(["b"]);
  });

  const WEITERER = /nur über eine Einladung/;

  it("ein weiterer Inhaber braucht eine eingelöste Inhaber-Einladung für seine Adresse, und jede reicht für einen", async () => {
    await expect(anlegen(sql, "c")).rejects.toThrow(WEITERER);
    await sql`insert into invitations (token_hash, role, label, created_by, expires_at) values ('offen', 'inhaber', 'c', 'a', now() + interval '1 day')`;
    await expect(anlegen(sql, "c")).rejects.toThrow(WEITERER);
    await sql`insert into invitations (token_hash, role, label, created_by, expires_at, accepted_at, accepted_email)
      values ('kanzlei', 'steuerberatung', 'c', 'a', now() + interval '1 day', now(), 'c@example.de')`;
    await expect(anlegen(sql, "c")).rejects.toThrow(WEITERER);
    await eingeladen("c@example.de");
    await anlegen(sql, "c");
    await sql`update invitations set user_id = 'c' where token_hash = 'c@example.de'`;
    await AENDERUNG.entfernen(sql, "c");
    await expect(anlegen(sql, "c")).rejects.toThrow(WEITERER);
    // Zwischen Einlösen und Anlegen gesperrt: Die Einladung des Gesperrten reicht nicht mehr
    await eingeladen("d@example.de");
    await AENDERUNG.sperren(sql, "a");
    await expect(anlegen(sql, "d")).rejects.toThrow(WEITERER);
    // Andere Rollen betrifft das nicht
    await sql`insert into "user" (id, name, email, role) values ('v', 'V', 'v@example.de', 'vertrieb')`;
  });

  it("aus zwei gleichzeitigen Einrichtungen entsteht ein Inhaber", async () => {
    await leeren(sql)`truncate "user", invitations cascade`;
    const [{ pid }] = (await zweite`select pg_backend_pid() as pid`) as unknown as [{ pid: number }];
    let zweiter: Promise<unknown> | undefined;
    await sql.begin(async (tx) => {
      await anlegen(tx, "a");
      zweiter = zweite.begin((tx2) => anlegen(tx2, "b"));
      zweiter.catch(() => {});
      await wartetAufSperre(pid);
    });
    await expect(zweiter).rejects.toThrow(WEITERER);
    expect(await aktive()).toEqual(["a"]);
  });
});
