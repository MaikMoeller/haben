import { randomBytes } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { klaeren } from "../finanzamt/test-klaeren.ts";
import { beimSendenBeendet } from "./test-abbruch.ts";

/**
 * Nach einer Wiederherstellung ohne HABEN_ENCRYPTION_KEY ist der gespeicherte Stand nicht lesbar
 * (docs/architektur.md: das Zertifikat „müsste neu hochgeladen werden“, sonst geht der Betrieb weiter)
 */
describe.skipIf(!testDatabaseUrl)("Klären ohne lesbaren Sendestand (Postgres)", () => {
  let sql: postgres.Sql;

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, email) values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY', 'max@example.com')
      on conflict (id) do update set name = excluded.name, strasse = excluded.strasse, plz = excluded.plz, ort = excluded.ort, steuernummer = excluded.steuernummer, bundesland = excluded.bundesland, email = excluded.email`;
    const { encrypt } = await import("../../crypto.ts");
    await sql`insert into elster_certificates (filename, ciphertext) values ('test.pfx', ${encrypt(new Uint8Array([7, 7]))})`;
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("„angekommen“ nennt den Ausweg, „nicht angekommen“ gibt das Senden wieder frei und sagt, was fehlt", async () => {
    const { sendMessage } = await import("../finanzamt/index.ts");
    const { SPERRE, unklareUebermittlung } = await import("./index.ts");
    const nachricht = { topic: "nachricht" as const, betreff: "Fristverlängerung", text: "Bitte um Verlängerung." };
    const { id } = await beimSendenBeendet(sql, (client) => sendMessage("test-user", nachricht, client, { kind: "send", pin: "1", herstellerId: "12345" }));
    expect(await unklareUebermittlung(SPERRE.nachricht("nachricht"))).not.toBeNull();
    // Mit einem anderen Schlüssel verschlüsselt
    await sql`update elster_jobs set ciphertext = ${randomBytes(400)} where id = ${id}`;
    await expect(klaeren(id, "angekommen")).rejects.toThrow("nicht mehr entschlüsseln");
    expect(await unklareUebermittlung(SPERRE.nachricht("nachricht"))).not.toBeNull();
    expect(await klaeren(id, "nicht-angekommen")).toContain("Der Versuch fehlt im Verlauf");
    expect(await unklareUebermittlung(SPERRE.nachricht("nachricht"))).toBeNull();
  });
});
