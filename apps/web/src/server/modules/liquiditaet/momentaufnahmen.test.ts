import { addDays } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { firma } from "./test-liquiditaet.ts";

/*
 * Momentaufnahmen der Liquiditätsvorschau (#2539) gegen Postgres: je Woche eine, nachgeholt, wenn Haben am Montag nicht
 * lief, mit Audit und ohne Namen, nach zwei Jahren gelöscht. Die Aufnahme verdichtet nur die Vorschau; Kontenrahmen und
 * Versteuerung decken deren Tests ab.
 */

describe.skipIf(!testDatabaseUrl)("Liquiditätsvorschau: Momentaufnahmen (Postgres)", () => {
  const IBANS: Record<string, string> = {
    Giro: "DE02100100100006820101",
    Tagesgeld: "DE89370400440532013000",
    "Ohne Saldo": "DE02120300000000202051",
  };
  let sql: postgres.Sql;
  let liquiditaet: typeof import("./index.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    liquiditaet = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await firma(sql, { kontenrahmen: "SKR03", versteuerung: "ist" });
    await leeren(sql)`truncate liquidity_snapshots`;
  });

  async function konto(name: string, purpose: string, saldo: number | null) {
    const [row] = await sql<{ id: string }[]>`insert into bank_accounts (name, purpose, iban, ledger_index)
      values (${name}, ${purpose}, ${IBANS[name] ?? null}, ${purpose === "kreditkarte" ? 1 : null}) returning id`;
    await sql`insert into bank_imports (bank_account_id, filename, sha256, format, period_from, period_to, closing_balance, added, skipped)
      values (${row!.id}, ${`${name}.csv`}, ${row!.id.replaceAll("-", "").padEnd(64, "0")}, 'camt', '2026-11-01', '2026-11-19', ${saldo}, 1, 0)`;
    return row!.id;
  }

  /** Miete 5.000 € ohne Steuer per Bank je Monat ab 01.12.2026 */
  const miete = () => sql`insert into recurring_documents (name, status, supplier_name, payment, amounts, tax_shown, kleinbetrag,
      recurrence, anchor_day, start_date, next_date, due_days, sha256, filename, mime_type, size)
    values ('Miete', 'aktiv', 'Vermieter Muster', 'bank', ${JSON.stringify([{ taxRate: 0, net: 500_000, tax: 0, category: "miete" }])}::jsonb,
            false, false, 'P1M', 1, '2026-01-01', '2026-12-01', 0, ${"b".repeat(64)}, 'vertrag.pdf', 'application/pdf', 1)`;

  const aufnahmen = () =>
    sql<{ date: string; week: string; start: number; konten: string[]; tage: number[]; wochen: { von: string; bis: string; quellen: object }[] }[]>`
      select date::text, week::text, start_balance::int as start, account_ids as konten, to_jsonb(daily_balances) as tage, weeks as wochen
      from liquidity_snapshots order by date`;

  it("speichert Startstand, Konten, 91 Tagesstände und Summen je Quelle, mit Akteur im Audit-Log und ohne Namen", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    const karte = await konto("Karte", "kreditkarte", -20_000);
    await konto("Tagesgeld", "ruecklage", 700_000);
    await konto("Ohne Saldo", "geschaeft", null);
    await miete();
    // Freitag, 20.11.2026
    expect(await liquiditaet.runDueMomentaufnahme("2026-11-20")).toEqual({ aufgenommen: true, geloescht: 0 });

    const [a, ...weitere] = await aufnahmen();
    expect(weitere).toEqual([]);
    expect(a).toMatchObject({ date: "2026-11-20", week: "2026-11-16", start: 980_000 });
    expect(a!.konten.toSorted()).toEqual([giro, karte].toSorted());
    expect(a!.tage).toHaveLength(91);
    // 01.12. ist der zwölfte Tag: 10.000 € − 200 € Karte, dann − 5.000 € Miete
    expect(a!.tage.slice(10, 12)).toEqual([980_000, 480_000]);
    expect(a!.wochen.find((w) => w.von === "2026-11-30")).toEqual({ von: "2026-11-30", bis: "2026-12-06", quellen: { dauerbeleg: -500_000 } });

    const audit = await sql<{ actor: string; neu: object }[]>`select actor, new_value as neu from audit_log where table_name = 'liquidity_snapshots'
      order by id desc limit 1`;
    expect(audit[0]!.actor).toBe("system:liquiditaet");
    expect(JSON.stringify([a, audit[0]!.neu])).not.toMatch(/Vermieter|Miete|Giro/);
  });

  it("je Woche eine: weitere Läufe und gleichzeitige Läufe legen keine zweite an, ein verpasster Montag wird nachgeholt", async () => {
    await konto("Giro", "geschaeft", 1_000_000);
    const gleichzeitig = await Promise.all([1, 2].map(() => liquiditaet.runDueMomentaufnahme("2026-11-16")));
    expect(gleichzeitig.filter((r) => r.aufgenommen)).toHaveLength(1);
    expect(await liquiditaet.runDueMomentaufnahme("2026-11-22")).toEqual({ aufgenommen: false, geloescht: 0 });
    // Montag, 23.11., lief Haben nicht
    expect(await liquiditaet.runDueMomentaufnahme("2026-11-25")).toEqual({ aufgenommen: true, geloescht: 0 });
    expect(await liquiditaet.runDueMomentaufnahme("2026-11-30")).toEqual({ aufgenommen: true, geloescht: 0 });
    expect((await aufnahmen()).map((a) => a.date)).toEqual(["2026-11-16", "2026-11-25", "2026-11-30"]);
  });

  it("Zahlungsdienstleister ohne Umsätze und Anfangsbestand stehen mit 0 € da, zählen aber nicht zu den Konten im Startstand", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    await sql`insert into bank_accounts (name, purpose, provider, ledger_index) values ('PayPal', 'zahlungsdienstleister', 'paypal', 1)`;
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    expect((await aufnahmen())[0]!.konten).toEqual([giro]);
  });

  it("eine Aufnahme mit Datum in der Zukunft (Uhr ging vor) hält die folgenden Wochen nicht auf", async () => {
    await konto("Giro", "geschaeft", 1_000_000);
    await liquiditaet.runDueMomentaufnahme("2027-06-14");
    expect(await liquiditaet.runDueMomentaufnahme("2026-11-16")).toEqual({ aufgenommen: true, geloescht: 0 });
  });

  it("ohne bekannten Kontostand keine Aufnahme, sie folgt in derselben Woche, sobald er da ist", async () => {
    await konto("Ohne Saldo", "geschaeft", null);
    expect(await liquiditaet.runDueMomentaufnahme("2026-11-16")).toEqual({ aufgenommen: false, geloescht: 0 });
    await konto("Giro", "geschaeft", 1_000_000);
    expect(await liquiditaet.runDueMomentaufnahme("2026-11-18")).toEqual({ aufgenommen: true, geloescht: 0 });
  });

  it("löscht Aufnahmen nach zwei Jahren und hält das im Audit-Log fest", async () => {
    await konto("Giro", "geschaeft", 1_000_000);
    for (const tag of ["2026-11-16", "2026-11-23"]) await liquiditaet.runDueMomentaufnahme(tag);
    expect(await liquiditaet.runDueMomentaufnahme("2028-11-16")).toMatchObject({ geloescht: 0 });
    expect(await liquiditaet.runDueMomentaufnahme(addDays("2028-11-16", 1))).toEqual({ aufgenommen: false, geloescht: 1 });
    expect((await aufnahmen()).map((a) => a.date)).toEqual(["2026-11-23", "2028-11-16"]);
    const [audit] = await sql<{ actor: string; alt: { date: string } }[]>`select actor, old_value as alt from audit_log
      where table_name = 'liquidity_snapshots' order by id desc limit 1`;
    expect(audit).toMatchObject({ actor: "system:liquiditaet", alt: { date: "2026-11-16" } });
  });

  it("nimmt nur den Montag der Woche, in der die Aufnahme liegt", async () => {
    const einfuegen = (tag: string, woche: string) => sql`insert into liquidity_snapshots (date, week, start_balance, account_ids, daily_balances, weeks)
      values (${tag}, ${woche}, 0, '[]', '{}', '[]')`;
    await expect(einfuegen("2026-11-25", "2026-11-16")).rejects.toThrow(/liquidity_snapshots_week_of_date/);
    await expect(einfuegen("2026-11-25", "2026-11-25")).rejects.toThrow(/liquidity_snapshots_week_of_date/);
    // Sonntag
    await einfuegen("2026-11-29", "2026-11-23");
  });

  it("lehnt Ändern und TRUNCATE ab", async () => {
    await konto("Giro", "geschaeft", 1_000_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    await expect(sql`update liquidity_snapshots set start_balance = 0`).rejects.toThrow();
    await expect(sql`truncate liquidity_snapshots`).rejects.toThrow();
  });
});
