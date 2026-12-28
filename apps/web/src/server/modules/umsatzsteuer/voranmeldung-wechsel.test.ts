import type { ElsterClient } from "@haben/elster";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { EricGeprueftClient } from "../../test-eric.ts";
import { beimSendenBeendet } from "../elster/test-abbruch.ts";

/** Dieselben Umsätze dürfen nicht für einen Monat und sein Quartal gemeldet werden (#4294) */
describe.skipIf(!testDatabaseUrl)("Wechsel des Voranmeldungszeitraums, während eine Voranmeldung unterwegs ist (Postgres)", () => {
  let vat: typeof import("./vat.ts");
  let zeitraum: typeof import("./zeitraum.ts");
  let elster: typeof import("../elster/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const januar = { year: 2026, month: 1 };
  const q1 = { year: 2026, month: 41 };

  beforeAll(async () => {
    sql = await setupTestDb();
    vat = await import("./vat.ts");
    zeitraum = await import("./zeitraum.ts");
    elster = await import("../elster/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate elster_jobs, vat_frequencies, vat_return_submissions, vat_returns, elster_certificates, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, email, einkunftsart, taetigkeit)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY', 'max@example.com', 'selbstaendig', 'Softwareentwicklung')`;
    const { encrypt } = await import("../../crypto.ts");
    await sql`insert into elster_certificates (filename, ciphertext) values ('test.pfx', ${encrypt(Buffer.from("pfx"))})`;
  });

  const stelle = (frequency: "monatlich" | "vierteljaehrlich" | "keine", fromMonth = 1) => zeitraum.saveFrequency(actor, { year: 2026, fromMonth, frequency });
  const entwurf = (period: typeof q1) => vat.saveDraft(actor, period, { kz81: 100_000, kz86: 0, kz66: 0 });
  const senden = async (period: typeof q1, client: ElsterClient) =>
    vat.submitReturn(actor, (await entwurf(period)).id, client, { kind: "send", pin: "1", herstellerId: "12345" });
  /** Wie ERiC, nicht als simuliert erkennbar; `unterwegs` läuft, während die Voranmeldung beim Finanzamt ankommt */
  function eric(unterwegs: () => Promise<unknown> = async () => {}): ElsterClient {
    const fake = new EricGeprueftClient();
    return {
      validate: (...args) => fake.validate(...args),
      fetchPostfach: (...args) => fake.fetchPostfach(...args),
      send: async (...args) => {
        await unterwegs();
        return fake.send(...args);
      },
    };
  }
  const beimFinanzamt = () => sql`select year, month from vat_returns where status = 'sent' order by month`;

  async function wartetAufSperre() {
    for (let i = 0; i < 500; i++) {
      const [w] = await sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
      if (w!.n > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("Der Wechsel wartet nicht.");
  }

  it.each([
    ["1. Quartal", "vierteljaehrlich", "monatlich", q1, januar],
    ["Januar", "monatlich", "vierteljaehrlich", januar, q1],
  ] as const)(
    "lehnt den Wechsel ab, während die Voranmeldung für %s gesendet wird",
    async (_name, vorher, nachher, erst, dann) => {
      await stelle(vorher);
      let wechsel: unknown;
      await senden(
        erst,
        eric(async () => {
          wechsel = await stelle(nachher).catch((error: unknown) => error);
        }),
      );
      expect(String(wechsel)).toMatch(/wird gerade gesendet/);
      await expect(senden(dann, eric())).rejects.toThrow(/passt die Voranmeldung nicht zum eingestellten Zeitraum/);
      expect(await beimFinanzamt()).toEqual([erst]);
      // Danach gilt sie als gesendet
      await expect(stelle(nachher)).rejects.toThrow(/schon eine Voranmeldung gesendet/);
    },
    30_000,
  );

  it("lehnt den Wechsel ab, bis eine unklare Übermittlung geklärt ist", async () => {
    await stelle("vierteljaehrlich");
    const { id } = await beimSendenBeendet(sql, (client) => senden(q1, client));
    // Laut Datenbank läuft der Auftrag noch, die Sendesperre ist aber frei
    await expect(stelle("monatlich")).rejects.toThrow(/1\. Quartal 2026.*unklar/);
    expect(await elster.auftragStand(id)).toMatchObject({ status: "unklar" });
    await expect(stelle("monatlich")).rejects.toThrow(/1\. Quartal 2026.*unklar/);
    await expect(stelle("keine")).rejects.toThrow(/1\. Quartal 2026.*unklar/);

    const { klaeren } = await import("../finanzamt/test-klaeren.ts");
    await klaeren(id, "nicht-angekommen");
    expect(await stelle("monatlich")).toMatchObject({ orphanedDrafts: ["1. Quartal 2026"] });
    await senden(januar, eric());
    expect(await beimFinanzamt()).toEqual([januar]);
  }, 30_000);

  it("nimmt einen Wechsel an, zu dem die laufende Voranmeldung weiter passt", async () => {
    await stelle("vierteljaehrlich");
    await senden(
      q1,
      eric(() => stelle("monatlich", 4)),
    );
    expect(await beimFinanzamt()).toEqual([q1]);
    expect(await sql`select from_month, frequency from vat_frequencies order by from_month`).toEqual([
      { from_month: 1, frequency: "vierteljaehrlich" },
      { from_month: 4, frequency: "monatlich" },
    ]);
  }, 30_000);

  it("übersieht keine Voranmeldung, die beim Speichern gerade erst entsteht", async () => {
    await stelle("vierteljaehrlich");
    const wechsel = await sql.begin(async (tx) => {
      await tx`insert into vat_returns (year, month) values (${q1.year}, ${q1.month})`;
      const laeuft = stelle("monatlich");
      await wartetAufSperre();
      return { laeuft };
    });
    expect(await wechsel.laeuft).toMatchObject({ orphanedDrafts: ["1. Quartal 2026"] });
  }, 30_000);
});
