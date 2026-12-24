import type { ElsterClient, ElsterResult } from "@haben/elster";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { EricGeprueftClient } from "../../test-eric.ts";

/*
 * Wer schon an der Sendesperre wartet (zweiter Tab), während eine Übermittlung unklar endet, darf danach nicht durch (#3825).
 * „Unklar“ steht erst nach dem Lösen der Sperre in der Datenbank; ein Trigger hält dieses Fenster offen, damit der Test nicht
 * vom Zufall abhängt.
 */
describe.skipIf(!testDatabaseUrl)("Wartende an der Sendesperre (Postgres)", () => {
  let sql: postgres.Sql;
  let elster: typeof import("./index.ts");
  let finanzamt: typeof import("../finanzamt/index.ts");
  let dauerfrist: typeof import("../umsatzsteuer/dauerfrist.ts");
  const actor = "test-user";
  const optionen = { kind: "send" as const, pin: "1", herstellerId: "12345" };
  const ZEITGRENZE: Partial<ElsterResult> = { ok: false, code: 610101283, message: "Zeitüberschreitung.", unklar: true, transferTicket: undefined };
  const UNKLAR = { status: "fehler", meldung: expect.stringMatching(/^Ob die Übermittlung vom .* angekommen ist, ist unklar\. Kläre das zuerst/) };

  beforeAll(async () => {
    sql = await setupTestDb();
    elster = await import("./index.ts");
    finanzamt = await import("../finanzamt/index.ts");
    dauerfrist = await import("../umsatzsteuer/dauerfrist.ts");
    await sql`create function test_langsam() returns trigger language plpgsql as $$ begin perform pg_sleep(0.3); return new; end $$`;
    await sql`create trigger test_langsam before update on elster_jobs for each row when (new.status <> 'running') execute function test_langsam()`;
    await sql`create function test_erste_scheitert() returns trigger language plpgsql as $$ begin
      if new.betreff = 'Erste ohne Protokoll' then raise exception 'Datenbank weg'; end if; return new; end $$`;
    await sql`create function test_nicht_speichern() returns trigger language plpgsql as $$ begin raise exception 'Datenbank weg'; end $$`;
    await sql`create trigger test_erste_scheitert before insert on elster_messages for each row execute function test_erste_scheitert()`;
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate elster_jobs, elster_messages, vat_extension_submissions, vat_extensions, elster_certificates, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, email) values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY', 'max@example.com')`;
    const { encrypt } = await import("../../crypto.ts");
    await sql`insert into elster_certificates (filename, ciphertext) values ('test.pfx', ${encrypt(new Uint8Array([7, 7]))})`;
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const wartende = async () => (await sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`)[0]!.n as number;

  /** ERiC antwortet auf die erste Sendung erst, wenn jemand an der Sendesperre wartet, und zwar mit `erste`; ein Fehler kommt sofort */
  function eric(erste: Partial<ElsterResult> | Error) {
    const fake = new EricGeprueftClient();
    const gesendet: string[] = [];
    const client: ElsterClient = {
      validate: (xml) => fake.validate(xml),
      fetchPostfach: (...args) => fake.fetchPostfach(...args),
      send: async (xml, ...args) => {
        gesendet.push(xml);
        if (erste instanceof Error && gesendet.length === 1) throw erste;
        const antwort = await fake.send(xml, ...args);
        if (gesendet.length > 1) return antwort;
        await expect.poll(wartende, { timeout: 5_000 }).toBe(1);
        return { ...antwort, ...erste };
      },
    };
    return { client, gesendet };
  }

  const starten = (schluessel: string, arbeit: () => Promise<unknown>) => elster.starteAuftrag({ schluessel, vorgang: "send", actor, arbeit });

  const senden = (client: ElsterClient, betreff: string) =>
    finanzamt.sendMessage(actor, { topic: "nachricht", betreff, text: "Bitte um Verlängerung bis Ende Februar." }, client, optionen);

  async function ende({ auftrag }: { auftrag: string }) {
    await expect.poll(async () => (await elster.auftragStand(auftrag)).status, { timeout: 10_000 }).not.toBe("laeuft");
    return elster.auftragStand(auftrag);
  }

  it.each([
    ["ohne Antwort", "Erste", ZEITGRENZE, "unklar", UNKLAR, 1],
    ["ohne Protokoll", "Erste ohne Protokoll", { transferTicket: "eh3573sftqcw8m4iiw9b3f6g2o9u7avt" }, "unklar", UNKLAR, 1],
    ["mit Antwort", "Erste", {}, "fertig", { status: "fertig" }, 2],
    ["mit Ablehnung", "Erste", { ok: false, code: 610101210, message: "Fehler im Transferheader." }, "fertig", { status: "fertig" }, 2],
  ] as const)("eine zweite Nachricht wartet auf eine Übermittlung %s", async (_name, betreff, antwort, erste, zweite, anzahl) => {
    const { client, gesendet } = eric(antwort);
    const a = await starten("a", () => senden(client, betreff));
    await expect.poll(() => gesendet.length).toBe(1);
    const b = await starten("b", () => senden(client, "Zweite"));
    expect(await ende(a)).toMatchObject({ status: erste });
    expect(await ende(b)).toMatchObject(zweite);
    expect(gesendet).toHaveLength(anzahl);
  });

  it("ein vor dem Senden gescheiterter Auftrag, dessen Abschluss noch fehlt, sperrt die nächste Nachricht nicht", async () => {
    const { client } = eric(new Error("ENOSPC: no space left on device"));
    await sql`create trigger test_nicht_speichern before update on elster_jobs for each row when (new.status <> 'running') execute function test_nicht_speichern()`;
    const a = await starten("a", () => senden(client, "Erste"));
    // Gemeldet werden der Fehler der Arbeit und der des Abschlusses
    await expect.poll(() => vi.mocked(console.error).mock.calls.length, { timeout: 5_000 }).toBeGreaterThanOrEqual(2);
    await sql`drop trigger test_nicht_speichern on elster_jobs`;
    const b = await starten("b", () => senden(client, "Zweite"));
    expect(await ende(b)).toMatchObject({ status: "fertig" });
    expect(await ende(a)).toMatchObject({ status: "fehler" });
  });

  it("ein Auftrag, der während der Prüfung unklar endet, fällt trotzdem auf", async () => {
    const { db } = await import("../../db/index.ts");
    const { unklareAblehnen } = await import("./unklar.ts");
    const lockKey = elster.SPERRE.nachricht("nachricht");
    const [job] = await sql`insert into elster_jobs (id, key, operation, lock_key, title, handed_over_at, ciphertext)
      values (gen_random_uuid(), 'k', 'send', ${lockKey}, 'Nachricht', now(), '\\x01') returning id`;
    // Der Auftrag läuft: Eine eigene Verbindung hält seine Sperre
    const laeuft = await sql.reserve();
    await laeuft`select pg_advisory_lock(hashtext(${`haben.elster-auftrag.${job!.id}`}))`;
    // Sobald eine Abfrage ihn nicht findet, endet er unklar: Eine zweite, die nur laufende sucht, fände ihn dann auch nicht
    const select = db.select.bind(db);
    vi.spyOn(db, "select").mockImplementation(((...felder: Parameters<typeof select>) => {
      const abfrage = select(...felder);
      const from = abfrage.from.bind(abfrage) as (tabelle: unknown) => { execute: () => Promise<unknown[]> };
      return Object.assign(abfrage, {
        from: (tabelle: unknown) => {
          const query = from(tabelle);
          const lesen = query.execute;
          return Object.assign(query, {
            execute: async () => {
              const zeilen = await lesen();
              if (zeilen.length === 0) await sql`update elster_jobs set status = 'unknown', message = 'x', finished_at = now() where id = ${job!.id}`;
              return zeilen;
            },
          });
        },
      });
    }) as never);
    try {
      await expect(unklareAblehnen(lockKey)).rejects.toThrow("Kläre das zuerst an der Abgabe");
    } finally {
      await laeuft`select pg_advisory_unlock_all()`;
      laeuft.release();
    }
  });

  it("ein Vermerk wartet auf eine Dauerfristverlängerung ohne Antwort und schreibt sie nicht fest", async () => {
    const { client, gesendet } = eric(ZEITGRENZE);
    const angaben = { year: 2026, sondervorauszahlung: 400_000, berichtigt: false };
    const a = await starten("dauerfrist.2026", () => dauerfrist.submitDauerfrist(actor, client, { ...optionen, ...angaben }));
    await expect.poll(() => gesendet.length).toBe(1);
    await expect(dauerfrist.saveDauerfrist(actor, { year: 2026, active: true, sondervorauszahlung: 100_000 })).rejects.toThrow(
      "Kläre das zuerst an der Abgabe",
    );
    expect(await ende(a)).toMatchObject({ status: "unklar" });
    expect(await sql`select year from vat_extensions`).toEqual([]);
  });
});
