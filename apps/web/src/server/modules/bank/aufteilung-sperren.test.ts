import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { ACTOR, sperrtest } from "../../testdaten/test-banksperren.ts";
import type { SplitInput } from "./allocation.ts";

type Teil = SplitInput["parts"][number];

describe.skipIf(!testDatabaseUrl)("Sperren bei Aufteilungen (Postgres)", { timeout: 30_000 }, () => {
  let sql: postgres.Sql;
  let bank: typeof import("./index.ts");
  const { einrichten, zeile, kontoMit, gleichzeitig, protokoll, zuordnung } = sperrtest();
  const tag = "2026-10-29";
  const gebuehr = { kind: "gebuehren", amount: -1_00 } as const;

  beforeAll(async () => {
    ({ sql, bank } = await einrichten("SKR03", "ist"));
    await sql`update company set rechtsform = 'gmbh'`;
  }, 60_000);
  afterAll(() => sql?.end());

  async function darlehen(openingBalance = 300_00) {
    return bank.createLoan(ACTOR, { name: "Kredit", lender: "bank", term: "bis5", purpose: "betrieb", openingBalance, openingDate: "2026-01-01" });
  }

  const tilgung = (loanId: string) => ({ kind: "darlehen", darlehen: { loanId, part: "tilgung" }, amount: -100_00 }) as const;

  async function rueckzahlung() {
    const { ids } = await kontoMit("fints", [zeile(tag, "Eingang", 300_00)]);
    await bank.allocate(ACTOR, { transactionId: ids[0]!, kind: "ueberzahlung", amount: 300_00 });
    return { kind: "ueberzahlung", overpaymentId: await zuordnung(ids[0]!), amount: -100_00 } as const;
  }

  async function gegenEinzelzahlung(teil: Teil) {
    const { ids } = await kontoMit("fints", [zeile(tag, "Mit Gebühr", teil.amount + gebuehr.amount), zeile(tag, "Einzeln", teil.amount)]);
    const teilen = () => bank.allocateSplit(ACTOR, { transactionId: ids[0]!, parts: [gebuehr, teil] });
    const einzeln = () => bank.allocate(ACTOR, { transactionId: ids[1]!, ...teil });
    return gleichzeitig(protokoll, teilen, einzeln);
  }

  it("sperrt das Darlehen vor der Gebühr", async () => {
    expect(await gegenEinzelzahlung(tilgung(await darlehen()))).toEqual([]);
  });

  it("sperrt die Überzahlung vor der Gebühr", async () => {
    expect(await gegenEinzelzahlung(await rueckzahlung())).toEqual([]);
  });

  it("sperrt die abgegebene Umsatzsteuer-Voranmeldung vor der Gebühr", async () => {
    const [meldung] = await sql<{ id: string }[]>`insert into vat_returns (year, month, kz83, status, sent_at)
      values (2026, 8, 30000, 'sent', now()) returning id`;
    const vatReturnId = meldung!.id;
    expect(await gegenEinzelzahlung({ kind: "ustva", vatReturnId, amount: -100_00 })).toEqual([]);
    const [zahlung] = await sql<{ id: string }[]>`select id from allocations where vat_return_id = ${vatReturnId} and split_id is not null`;
    const { withActor } = await import("../../db/actor.ts");
    await withActor(ACTOR, async (tx) => {
      await bank.lockAllocatedTransactions(tx, [zahlung!.id]);
      expect(await sql`select id from vat_returns where id = ${vatReturnId} for update skip locked`).toHaveLength(0);
    });
  });

  it("sperrt die Steuerrückstellung vor der Gebühr und verbraucht sie nur einmal", async () => {
    const { createManualEntry } = await import("../buchhaltung/index.ts");
    await createManualEntry(
      ACTOR,
      {
        kind: "umbuchung",
        date: "2025-12-31",
        description: "Steuerrückstellung 2025",
        lines: [
          { account: "2200", debit: 150_00, credit: 0 },
          { account: "0963", debit: 0, credit: 150_00 },
        ],
      },
      "2026-01-15",
    );
    const steuer = { art: "kst", jahr: 2025, posten: "steuer" } as const;
    expect(await gegenEinzelzahlung({ kind: "steuer", steuer, amount: -100_00 })).toEqual([]);
    const [summe] = await sql`select sum(debit)::bigint as verbraucht from journal_lines where account = '0963'`;
    expect(summe!.verbraucht).toBe(150_00);
  });

  it("lässt bei einer Vorauszahlung die Sperren für Lohn und Steuerrückstellung frei", async () => {
    const { ids } = await kontoMit("fints", [zeile(tag, "Vorauszahlung", -101_00)]);
    const steuer = { art: "kst", jahr: 2026, posten: "steuer" } as const;
    const teilen = () => bank.allocateSplit(ACTOR, { transactionId: ids[0]!, parts: [gebuehr, { kind: "steuer", steuer, amount: -100_00 }] });
    const pruefen = async () => {
      const [frei] = await sql`select pg_try_advisory_xact_lock(hashtext('haben.lohnzahlung')) as lohn,
        pg_try_advisory_xact_lock(hashtext('haben.steuerrueckstellung')) as steuer`;
      expect(frei).toEqual({ lohn: true, steuer: true });
    };
    expect(await gleichzeitig(protokoll, teilen, pruefen, { zweiterWartet: false })).toEqual([]);
  });

  it("prüft nach dem Warten die bereits verminderte Restschuld", async () => {
    const fehler = await gegenEinzelzahlung(tilgung(await darlehen(150_00)));
    expect(fehler).toEqual([expect.stringContaining("höher als der Bestand")]);
  });

  it.each(["Darlehen", "Überzahlungen"])("sperrt zwei %s nach ID, auch bei umgekehrten Teilen", async (art) => {
    const kredite = art === "Darlehen";
    const teile = kredite ? [tilgung(await darlehen()), tilgung(await darlehen())] : [await rueckzahlung(), await rueckzahlung()];
    const id = (teil: (typeof teile)[number]) => (teil.kind === "darlehen" ? teil.darlehen.loanId : teil.overpaymentId);
    teile.sort((a, b) => id(a).localeCompare(id(b)));
    const erste = id(teile[0]!);
    const halten = (tx: postgres.TransactionSql) =>
      kredite ? tx`select id from loans where id = ${erste} for update` : tx`select id from allocations where id = ${erste} for update`;
    const { ids } = await kontoMit("fints", [zeile(tag, "Hin", -200_00), zeile(tag, "Zurück", -200_00), zeile(tag, "Reihenfolge", -200_00)]);
    const hin = () => bank.allocateSplit(ACTOR, { transactionId: ids[0]!, parts: teile });
    const zurueck = () => bank.allocateSplit(ACTOR, { transactionId: ids[1]!, parts: teile.toReversed() });
    expect(await gleichzeitig(halten, hin, zurueck)).toEqual([]);

    // Auch eine durchgehend absteigende Reihenfolge käme ohne Deadlock aus. Bei gesperrter kleiner ID muss die größere noch frei sein.
    const letzte = id(teile[1]!);
    const pruefen = async () => {
      const frei = kredite
        ? await sql`select id from loans where id = ${letzte} for update skip locked`
        : await sql`select id from allocations where id = ${letzte} for update skip locked`;
      expect(frei).toHaveLength(1);
    };
    const teilen = () => bank.allocateSplit(ACTOR, { transactionId: ids[2]!, parts: teile.toReversed() });
    expect(await gleichzeitig(halten, teilen, pruefen, { zweiterWartet: false })).toEqual([]);
  });

  it("sperrt beim Aufheben auch das Darlehen und die ursprüngliche Überzahlung eines späteren Teils", async () => {
    const kredit = await darlehen();
    const rueck = await rueckzahlung();
    const { ids } = await kontoMit("fints", [zeile(tag, "Aufteilung", -201_00)]);
    await bank.allocateSplit(ACTOR, { transactionId: ids[0]!, parts: [gebuehr, tilgung(kredit), rueck] });
    const id = await zuordnung(ids[0]!);
    const { withActor } = await import("../../db/actor.ts");
    await withActor(ACTOR, async (tx) => {
      await bank.lockAllocatedTransactions(tx, [rueck.overpaymentId]);
      expect(await sql`select id from allocations where id = ${rueck.overpaymentId} for update skip locked`).toHaveLength(0);
    });
    await withActor(ACTOR, async (tx) => {
      await bank.lockAllocatedTransactions(tx, [id]);
      expect(await sql`select id from loans where id = ${kredit} for update skip locked`).toHaveLength(0);
      expect(await sql`select id from allocations where id = ${rueck.overpaymentId} for update skip locked`).toHaveLength(0);
    });
  });
});
