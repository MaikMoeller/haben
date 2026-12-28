import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "./test-kontierung.ts";

vi.mock("./extraction.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./extraction.ts")>()),
  extractionAvailable: () => false,
}));

/* Nachträgliche Anschaffungskosten in Fremdwährung: Der Beleg wartet auf den Kurs, der Kurslauf bucht ihn (#3938). Erfundene Daten. */
describe.skipIf(!testDatabaseUrl)("Nachträgliche Anschaffungskosten warten auf den Kurs (Postgres, #3938)", () => {
  let sql: postgres.Sql;
  let andere: postgres.Sql;
  let belege: typeof import("./index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let buchhaltung: typeof import("../buchhaltung/index.ts");
  const actor = "nutzer";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    andere = postgres(testDatabaseUrl!, { max: 4, onnotice: () => {} });
    belege = await import("./index.ts");
    stammdaten = await import("../stammdaten/index.ts");
    buchhaltung = await import("../buchhaltung/index.ts");
  }, 60_000);
  afterAll(async () => {
    await andere?.end();
    await sql?.end();
  });
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-20T10:00:00Z") });
    await leeren(sql)`truncate asset_additions, asset_depreciations, assets, cost_centers, journal_lines, journal_entries, document_splits, document_amounts,
      documents, exchange_rates, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'ist', 'SKR03')`;
  });
  afterEach(() => vi.useRealTimers());

  const LINEAR = { name: "Kaffeeautomat", kind: "sonstiges", method: "linear", usefulLifeMonths: 60 } as const;

  async function entwurf(datum: string, net: number, asset: object, rest: object = {}) {
    seq++;
    const { id } = await belege.uploadDocument(actor, {
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, seq, 38]),
      filename: `nachtrag-${seq}.jpg`,
    });
    await belege.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Automaten GmbH",
        supplierUstId: "",
        invoiceNumber: `S-${seq}`,
        documentDate: datum,
        dueDate: null,
        category: "anlage",
        payment: "bank",
        note: "",
        amounts: [{ taxRate: 1900, net, tax: Math.round(net * 0.19) }],
        asset,
        ...rest,
      } as never),
    );
    return id;
  }
  async function anlage(datum = "2025-07-10") {
    const id = await entwurf(datum, 300_000, LINEAR);
    await belege.bookDocument(actor, id);
    return { documentId: id, id: (await sql<{ id: string }[]>`select id from assets where document_id = ${id}`)[0]!.id };
  }
  const usd = { currency: "USD", exchangeRate: null, amounts: [{ taxRate: 1900, net: 0, tax: 0, originalNet: 100_000, originalTax: 19_000 }] };
  const zu = (assetId: string) => ({ ...LINEAR, assetId });
  const codes = (e: unknown): string[] =>
    e && typeof e === "object" ? [String((e as { code?: string }).code ?? ""), ...codes((e as { cause?: unknown }).cause)] : [];
  async function warteAufSperre(pid: number) {
    for (let i = 0; i < 250; i++) {
      const [w] = await andere<{ pid: number }[]>`select pid from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))`;
      if (w) return w.pid;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("Sperrwartezeit ausgeblieben");
  }

  it("Fremdwährung ohne Kurs wartet auch zu einer vorhandenen Anlage", async () => {
    const { id } = await anlage();
    const beleg = await entwurf("2026-11-05", 0, zu(id), usd);
    await belege.bookDocument(actor, beleg);
    expect(await sql`select status from documents where id = ${beleg}`).toEqual([{ status: "wartend" }]);
  });

  it("Vorschau und Tageskurs nennen ohne Kurs nur den fehlenden Kurs", async () => {
    const { id } = await anlage();
    const beleg = await entwurf("2026-11-05", 0, zu(id), usd);
    const vorschau = await belege.belegBuchungsvorschau(beleg);
    expect(vorschau).toMatchObject({ problem: expect.stringContaining("Kurs für USD 11/2026 fehlt") });
    expect(JSON.stringify(vorschau)).not.toContain("positiv");
    await sql`update company set tageskurs = true`;
    await expect(belege.bookDocument(actor, beleg)).rejects.toThrow(/^(?!.*positiv).*Kein Kurs für USD/s);
  });

  it("Kurslauf bucht einen wartenden Beleg zu einer vorhandenen Anlage, während die AfA läuft: kein Deadlock", async () => {
    const { id } = await anlage();
    // Zweite Anlage mit Kostenstelle: An ihr hält der Test die AfA zwischen Anlagensperre und erster Buchung an
    const [kost] = await sql<{ id: string }[]>`insert into cost_centers(dimension,code,name,created_by) values('kost1','100','Halle','test') returning id`;
    const zweite = await anlage("2025-08-01");
    await sql`update assets set kost1_id = ${kost!.id} where id = ${zweite.id}`;
    const beleg = await entwurf("2026-11-05", 0, zu(id), usd);
    await belege.bookDocument(actor, beleg);
    expect(await sql`select status from documents where id = ${beleg}`).toEqual([{ status: "wartend" }]);
    await stammdaten.storeExchangeRates(actor, [{ currency: "USD", month: "2026-11", rate: "1.25" }], "bmf");

    const halter = await andere.reserve();
    await halter`begin`;
    await halter`select id from cost_centers where id = ${kost!.id} for no key update`;
    const [{ pid }] = (await halter`select pg_backend_pid() as pid`) as unknown as [{ pid: number }];
    const afa = buchhaltung.bookDepreciation(actor, 2025, "2032-01-01").then(
      () => null,
      (e: unknown) => e,
    );
    const afaPid = await warteAufSperre(pid);
    const kurse = belege.applyPublishedRates("system:kurse").then(
      () => null,
      (e: unknown) => e,
    );
    await warteAufSperre(afaPid);
    await halter`commit`;
    halter.release();
    const fehler = (await Promise.all([afa, kurse])).filter(Boolean);
    expect(fehler.flatMap(codes).filter(Boolean)).toEqual([]);
    expect(await sql`select status from documents where id = ${beleg}`).toEqual([{ status: "gebucht" }]);
    expect(await sql`select amount from asset_additions where asset_id = ${id}`).toEqual([{ amount: 80_000 }]);
  }, 30_000);
});
