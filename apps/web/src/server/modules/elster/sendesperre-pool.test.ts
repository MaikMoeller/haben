import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { klaeren } from "../finanzamt/test-klaeren.ts";
import { beimSendenBeendet } from "./test-abbruch.ts";

/** Mehr gleichzeitige Anfragen, als der Pool Verbindungen hat (10) */
const ANFRAGEN = 12;
const FRIST_MS = 8_000;

/** Unter der Sendesperre arbeitet jeder Aufruf auf einer zweiten Verbindung: Viele zugleich dürfen den Pool nicht füllen (#2941) */
describe.skipIf(!testDatabaseUrl)("Viele Vorgänge unter der Sendesperre zugleich (Postgres)", () => {
  let sql: postgres.Sql;
  let dbModul: typeof import("../../db/index.ts");
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    dbModul = await import("../../db/index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate elster_jobs, elster_messages, elster_certificates, vat_extensions, dividends, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, email) values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY', 'max@example.com')`;
    const { encrypt } = await import("../../crypto.ts");
    await sql`insert into elster_certificates (filename, ciphertext) values ('test.pfx', ${encrypt(new Uint8Array([7, 7]))})`;
  });

  /** Startet die Anfragen gleichzeitig und danach eine beliebige andere Abfrage der App; „hängt“, was nach der Frist nicht fertig ist */
  async function gleichzeitig(anfrage: () => Promise<unknown>) {
    const frist = new Promise<"hängt">((resolve) => setTimeout(() => resolve("hängt"), FRIST_MS));
    const laeufe = Array.from({ length: ANFRAGEN }, () => anfrage().catch(() => null));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const andere = dbModul.db.select({ id: dbModul.schema.company.id }).from(dbModul.schema.company);
    const stand = {
      anfragen: await Promise.race([Promise.all(laeufe).then(() => "fertig"), frist]),
      andereSeite: await Promise.race([andere.then(() => "fertig"), frist]),
    };
    // Hängende Verbindungen der App beenden, damit der Lauf nach einem Fehlschlag weitergeht
    if (stand.anfragen === "hängt") {
      await sql`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and wait_event_type = 'Lock'`;
      await Promise.all(laeufe);
    }
    return stand;
  }
  const FREI = { anfragen: "fertig", andereSeite: "fertig" };

  it("dieselbe Übermittlung klären", async () => {
    const { sendMessage } = await import("../finanzamt/index.ts");
    const nachricht = { topic: "nachricht" as const, betreff: "Fristverlängerung", text: "Bitte um Verlängerung." };
    const { id } = await beimSendenBeendet(sql, (client) => sendMessage(actor, nachricht, client, { kind: "send", pin: "1", herstellerId: "12345" }));
    const { SPERRE, unklareUebermittlung } = await import("./index.ts");
    await unklareUebermittlung(SPERRE.nachricht("nachricht"));
    expect(await gleichzeitig(() => klaeren(id, "nicht-angekommen"))).toEqual(FREI);
  }, 40_000);

  it("den Stand der Dauerfristverlängerung speichern", async () => {
    const { saveDauerfrist } = await import("../umsatzsteuer/index.ts");
    expect(await gleichzeitig(() => saveDauerfrist(actor, { year: 2026, active: true, sondervorauszahlung: null }))).toEqual(FREI);
  }, 40_000);

  it("dieselbe Ausschüttung stornieren", async () => {
    const { reverseAusschuettung } = await import("../ausschuettung/index.ts");
    const id = randomUUID();
    expect(await gleichzeitig(() => reverseAusschuettung(actor, id))).toEqual(FREI);
  }, 40_000);

  it("dieselbe Lohnsteuerbescheinigung vermerken", async () => {
    const { vermerkeLstb } = await import("../lohn/index.ts");
    const angaben = { employeeId: randomUUID(), year: 2026, art: "neu" as const, datum: "2027-01-10", kmId: "x", transferTicket: "abc", grund: "" };
    expect(await gleichzeitig(() => vermerkeLstb(actor, angaben, "2027-01-11"))).toEqual(FREI);
  }, 40_000);
});
