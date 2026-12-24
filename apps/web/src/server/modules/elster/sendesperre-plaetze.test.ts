import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/** Abgaben und Rechnungsmails der REST-API (rechnungen/external-finalize.ts) haben je eigene Plätze und halten sich nicht auf */
describe.skipIf(!testDatabaseUrl)("Plätze der Sendesperre (Postgres)", () => {
  let sql: postgres.Sql;
  let elster: typeof import("./index.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    elster = await import("./index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  const warte = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** Wie lange `versuch` braucht, während `belegt` läuft; höchstens 1 s */
  async function neben(belegt: Promise<unknown>[], versuch: () => Promise<unknown>) {
    await warte(300);
    const stand = await Promise.race([versuch().then(() => "läuft"), warte(1_000).then(() => "wartet")]);
    await Promise.all(belegt);
    return stand;
  }

  it("eine Übermittlung an ELSTER wartet nicht auf Rechnungsmails an einen langsamen Mailserver", async () => {
    const mails = Array.from({ length: 4 }, (_, i) => elster.mitVersandsperre(`haben.rechnung-versand.${i}`, () => warte(1_500)));
    expect(await neben(mails, () => elster.underSendLock(elster.SPERRE.dauerfrist(2026), "send", async () => {}))).toBe("läuft");
  }, 20_000);

  it("eine Rechnungsmail wartet nicht auf ein langes ERiC und Klicks an derselben Abgabe", async () => {
    const abgabe = elster.SPERRE.dauerfrist(2026);
    let gestartet = () => {};
    const laeuft = new Promise<void>((resolve) => (gestartet = resolve));
    const eric = elster.underSendLock(abgabe, "send", () => {
      gestartet();
      return warte(1_500);
    });
    await laeuft;
    const klicks = Array.from({ length: 3 }, () => elster.underSendLock(abgabe, "send", async () => {}));
    expect(await neben([eric, ...klicks], () => elster.mitVersandsperre("haben.rechnung-versand.1", async () => {}))).toBe("läuft");
  }, 20_000);
});
