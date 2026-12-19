import { ACCOUNTS } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

type Profil = { kr: "SKR03" | "SKR04"; versteuerung: "ist" | "soll" };

describe.skipIf(!testDatabaseUrl)("KOST1 an Folgebuchungen bei gemischten Vorzeichen und Rundung (Postgres, #484)", () => {
  let bank: typeof import("./index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let kostenstellen: typeof import("../kostenstellen/index.ts");
  let sql: postgres.Sql;
  const actor = "kost1-folge";
  const iban = "DE89370400440532013000";
  let lauf = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    invoices = await import("../rechnungen/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
    kostenstellen = await import("../kostenstellen/index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(p: Profil) {
    await leeren(sql)`truncate seals, audit_log, company, invoices, invoice_number_counters, contacts, journal_entries,
      allocations, write_offs, bank_transactions, bank_imports, bank_accounts, cash_entries, cost_centers cascade`;
    await sql`insert into company (id, name, rechtsform, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, kontenrahmen, versteuerung)
      values (1, 'Testfirma', 'einzelunternehmen', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '0941 1', '198/113/10010', 'DE123456789', 'BY', ${iban},
              ${p.kr}, ${p.versteuerung})`;
  }

  async function umsatz(datum: string, zweck: string, betrag: string) {
    const [tag, monat, jahr] = datum.split(".");
    const csv =
      `"Girokonto";"${iban}"\n\n` +
      `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n` +
      `"${datum}";"${datum}";"Gebucht";"Nordwerk Software GmbH";"Testfirma";"${zweck}";"Überweisung";"DE02120300000000202051";"${betrag}";"";"";""\n`;
    await bank.importStatement(actor, { bytes: new TextEncoder().encode(csv), filename: `${++lauf}-${tag}${monat}${jahr}.csv` }, null);
    return (await sql`select id from bank_transactions where purpose = ${zweck}`)[0]!.id as string;
  }

  /**
   * Rechnung: 19 % mit 60 € auf A und 40 € auf B, 7 % mit 10 € auf A, 0 % mit 5 € auf A und 5 € auf B; brutto 139,70 €.
   * Ohne `mitKost` dieselben Positionen ohne KOST1 (die Gegenprobe).
   */
  async function rechnung(mitKost: boolean, extra: Record<string, unknown> = {}, nurNullProzent = false) {
    const contact = await stammdaten.createContact(actor, {
      kundennummer: "",
      name: "Nordwerk Software GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "rechnung@nordwerk.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const a = mitKost ? await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "KOST_A", name: "A" }) : undefined;
    const b = mitKost ? await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "KOST_B", name: "B" }) : undefined;
    const zeile = (taxRate: number, preis: number, kost1Id?: string) => ({
      description: `Leistung ${taxRate}`,
      quantity: 1000,
      unit: "Psch.",
      unitPrice: preis,
      taxRate,
      ...(kost1Id ? { kost1Id } : {}),
    });
    const eigene = (extra as { zeilen?: [number, number, "a" | "b" | null][] }).zeilen;
    delete (extra as { zeilen?: unknown }).zeilen;
    const lines = eigene
      ? eigene.map(([satz, preis, k]) => zeile(satz, preis, k === "a" ? a : k === "b" ? b : undefined))
      : nurNullProzent
        ? [zeile(0, 50_000, a), zeile(0, 50_000, b)]
        : [zeile(1900, 6_000, a), zeile(1900, 4_000, b), zeile(700, 1_000, a), zeile(0, 500, a), zeile(0, 500, b)];
    const draft = await invoices.createDraft(actor, {
      contactId: contact.id,
      issueDate: "2026-09-25",
      serviceFrom: "2026-09-25",
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines,
      ...extra,
    } as never);
    return invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
  }

  /** Summe je Konto und Steuerschlüssel über Soll, Haben und Bemessungsgrundlage (ohne Zeilen, die sich ganz aufheben) */
  async function _summen() {
    const rows = await sql<{ account: string; tax_code: string | null; debit: number; credit: number; basis: number }[]>`
      select l.account, l.tax_code, sum(l.debit)::int as debit, sum(l.credit)::int as credit, sum(coalesce(l.basis, 0))::int as basis
        from journal_lines l group by l.account, l.tax_code order by l.account, l.tax_code`;
    return rows.map((r) => `${r.account}|${r.tax_code}|${r.debit}|${r.credit}|${r.basis}`);
  }

  /** Saldo (Soll minus Haben) je Konto und KOST1 */
  async function saldoJeKost1(konten: readonly string[]) {
    const rows = await sql<{ account: string; kost1: string | null; saldo: number }[]>`
      select l.account, l.kost1, sum(l.debit - l.credit)::int as saldo from journal_lines l where l.account in ${sql([...konten])}
       group by l.account, l.kost1 having sum(l.debit - l.credit) <> 0 order by l.account, l.kost1`;
    return rows.map((r) => `${r.account}|${r.kost1}|${r.saldo}`);
  }

  async function zahlen(invoiceId: string, betraege: number[]) {
    const ids: string[] = [];
    for (const [i, betrag] of betraege.entries()) {
      const id = await umsatz(`${String(28 + i).padStart(2, "0")}.09.26`, `Zahlung ${++lauf}`, (betrag / 100).toFixed(2).replace(".", ","));
      await bank.allocate(actor, { kind: "invoice", transactionId: id, invoiceId, amount: betrag });
      ids.push(id);
    }
    return ids;
  }

  const kr = "SKR04" as const;
  const unf = [ACCOUNTS[kr].ustNichtFaellig[1900]];

  it("Rabattposition ohne KOST1 (negativ): nach voller Zahlung steht „USt nicht fällig“ je KOST1 auf 0", async () => {
    await firma({ kr, versteuerung: "ist" });
    // 100 € auf A, 50 € auf B, 15 € Nachlass ohne Kostenstelle; brutto 160,65 €
    const r = await rechnung(true, {
      zeilen: [
        [1900, 10_000, "a"],
        [1900, 5_000, "b"],
        [1900, -1_500, null],
      ],
    });
    expect(r.gross).toBe(16_065);
    await zahlen(r.id, [16_065]);
    expect(await saldoJeKost1(unf)).toEqual([]);
  }, 60_000);

  it("Rabattposition mit eigener KOST1 (negativ): nach voller Zahlung steht „USt nicht fällig“ je KOST1 auf 0", async () => {
    await firma({ kr, versteuerung: "ist" });
    const r = await rechnung(true, {
      zeilen: [
        [1900, 10_000, "a"],
        [1900, -1_500, "b"],
      ],
    });
    await zahlen(r.id, [r.gross]);
    expect(await saldoJeKost1(unf)).toEqual([]);
  }, 60_000);

  it("drei Gruppen, kleine mittlere Teilzahlung (Rundungsrückfall): nach voller Zahlung steht „USt nicht fällig“ je KOST1 auf 0", async () => {
    await firma({ kr, versteuerung: "ist" });
    // 1.000 € auf A, 2,50 € auf B, 500 € ohne Kostenstelle; brutto 1.787,98 €
    const r = await rechnung(true, {
      zeilen: [
        [1900, 100_000, "a"],
        [1900, 250, "b"],
        [1900, 50_000, null],
      ],
    });
    expect(r.gross).toBe(178_798);
    await zahlen(r.id, [963, 100, 178_798 - 963 - 100]);
    expect(await saldoJeKost1(unf)).toEqual([]);
  }, 60_000);

  it.each([
    { kr: "SKR04", versteuerung: "soll" },
    { kr: "SKR03", versteuerung: "ist" },
  ] as const)(
    "$kr $versteuerung: Skonto und Forderungsausfall auf Rechnung mit gegenläufiger KOST1, danach DATEV-Export",
    async (p) => {
      await firma(p);
      await sql`update company set datev_berater_nr = '29098', datev_mandant_nr = '55003'`;
      // 44 € auf A, 29 € Nachlass auf B, 216 € ohne Kostenstelle: die Erlösschmälerung ließe sich nicht in DATEV-Sätze teilen
      const r = await rechnung(true, {
        zeilen: [
          [1900, 4_400, "a"],
          [1900, -2_900, "b"],
          [1900, 21_600, null],
        ],
      });
      const { datevExport } = await import("../auswertungen/index.ts");
      await bank.writeOff(actor, { kind: "skonto", invoiceId: r.id, date: "2026-10-05", amount: 825 });
      await expect(datevExport(2026)).resolves.toBeTruthy();
      await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-10-06" });
      await expect(datevExport(2026)).resolves.toBeTruthy();
    },
    60_000,
  );
});
