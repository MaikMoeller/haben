import { ACCOUNTS } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

describe.skipIf(!testDatabaseUrl)("Erhaltene Altanzahlungen beim EÜR-Wechsel (#418)", () => {
  let sql: postgres.Sql;
  let rechnungen: typeof import("../rechnungen/index.ts");
  let bank: typeof import("../bank/index.ts");
  let wechsel: typeof import("./index.ts");
  let kontakt: string;
  beforeAll(async () => {
    sql = await setupTestDb();
    rechnungen = await import("../rechnungen/index.ts");
    bank = await import("../bank/index.ts");
    wechsel = await import("./index.ts");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate accounting_transitions,year_closings,seals,audit_log,company,invoices,invoice_number_counters,contacts,journal_entries,bank_accounts,cash_entries cascade`;
    await sql`insert into company(id,name,strasse,plz,ort,email,telefon,steuernummer,bundesland,iban,rechtsform,kontenrahmen,versteuerung)
   values(1,'Musterbetrieb','Musterstraße 1','93047','Regensburg','rechnung@example.com','0941 1','198/113/10010','BY','DE89370400440532013000','einzelunternehmen','SKR03','soll')`;
    const [k] = await sql`insert into contacts(name,strasse,plz,ort) values('Musterkunde','Hafenallee 3','28217','Bremen') returning id`;
    kontakt = k!.id;
  });
  const saldo = async (jahr: number, konto: string) =>
    Number(
      (
        await sql`select coalesce(sum(l.debit-l.credit),0) as saldo from journal_lines l join journal_entries e on e.id=l.entry_id where l.account=${konto} and e.date >= ${`${jahr}-01-01`} and e.date < ${`${jahr + 1}-01-01`}`
      )[0]!.saldo,
    );
  it.each([
    ["einzelunternehmen", "SKR03", "soll", "EUR", "direkt"],
    ["ek", "SKR04", "ist", "EUR", "wechsel"],
    ["einzelunternehmen", "SKR04", "ist", "CHF", "direkt"],
    ["ek", "SKR03", "soll", "CHF", "wechsel"],
  ] as const)("%s, %s, %s, %s, %s: neue Anzahlung nach Bilanzbeginn festschreiben", async (rechtsform, frame, versteuerung, currency, kind) => {
    await sql`update company set rechtsform=${rechtsform},kontenrahmen=${frame},versteuerung=${versteuerung}`;
    if (currency === "CHF") await sql`update contacts set land='CH' where id=${kontakt}`;
    if (kind === "wechsel") await sql`insert into year_closings(year) values(2026)`;
    const e = await wechsel.bilanzEntwurf({ year: 2027, kind }, "2027-01-02");
    await wechsel.bilanzFestschreiben("test", { year: 2027, kind, stand: e.stand, balances: [], corrections: [], bestaetigt: true }, "2027-01-02");
    const entwurf = await rechnungen.createDraft("test", {
      contactId: kontakt,
      issueDate: "2027-01-03",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      variant: "abschlag",
      advanceType: "anzahlung",
      ...(currency === "CHF"
        ? { currency, exchangeRate: "0,94", taxTreatment: "drittland" as const, exemptionReason: "Nicht im Inland steuerbare Leistung" }
        : {}),
      lines: [{ description: "Anzahlung vor Leistung", quantity: 1000, unit: "Psch.", unitPrice: 30_000, taxRate: currency === "CHF" ? 0 : 1900 }],
    });
    const neu = await rechnungen.finalizeInvoice("test", entwurf.id, kleinunternehmerStand);
    expect(neu).toMatchObject({ advanceAccounting: "deferred", gross: currency === "CHF" ? 31_915 : 35_700 });
    expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
  });

  it.each([
    ["SKR03", "soll", 35_700, false],
    ["SKR03", "soll", 11_900, false],
    ["SKR03", "soll", 11_900, true],
    ["SKR03", "soll", 0, false],
    ["SKR04", "ist", 35_700, false],
    ["SKR04", "ist", 11_900, false],
    ["SKR04", "ist", 11_900, true],
    ["SKR04", "ist", 0, false],
  ] as const)(
    "%s/%s: %i Cent vor dem Wechsel, Rest vor Leistung %s",
    async (kr, versteuerung, bezahlt, vorLeistung) => {
      await sql`update company set kontenrahmen=${kr}::kontenrahmen,versteuerung=${versteuerung}`;
      const k = ACCOUNTS[kr];
      const anforderung = await rechnungen.createDraft("test", {
        contactId: kontakt,
        issueDate: "2026-12-01",
        serviceFrom: null,
        serviceTo: null,
        paymentTermDays: 14,
        format: "zugferd",
        note: "",
        variant: "abschlag",
        advanceType: "anzahlung",
        lines: [{ description: "Anzahlung vor Leistung", quantity: 1000, unit: "Psch.", unitPrice: 30_000, taxRate: 1900 }],
      });
      const alt = await rechnungen.finalizeInvoice("test", anforderung.id, kleinunternehmerStand);
      expect(alt.advanceAccounting).toBeNull();
      if (bezahlt > 0) await bank.createCashInvoiceEntry("test", { invoiceId: alt.id, date: "2026-12-12", amount: bezahlt }, "2026-12-12");
      await sql`insert into year_closings(year) values(2026)`;
      const entwurf = await wechsel.bilanzEntwurf({ year: 2027, kind: "wechsel" }, "2028-03-01");
      const netto = bezahlt === 35_700 ? 30_000 : bezahlt === 11_900 ? 10_000 : 0;
      expect(entwurf.balances.find((r) => r.account === k.erhalteneAnzahlungen)?.saldo ?? 0).toBe(netto === 0 ? 0 : -netto);
      expect(entwurf.balances.find((r) => r.account === k.forderungen)?.saldo ?? 0).toBe(0);
      if (netto > 0) expect(entwurf.corrections).toContainEqual(expect.objectContaining({ betrag: -netto }));
      await wechsel.bilanzFestschreiben(
        "test",
        {
          year: 2027,
          kind: "wechsel",
          stand: entwurf.stand,
          balances: entwurf.balances,
          corrections: [
            { bezeichnung: "Erhaltene Anzahlung", betrag: -netto, begruendung: "Netto bereits in der EÜR des Vorjahres als Einnahme berücksichtigt." },
          ],
          bestaetigt: true,
        },
        "2028-03-01",
      );
      const { advanceReceivablesAt } = await import("../rechnungen/advance-receivables.ts");
      const bestand = await advanceReceivablesAt("2027-01-01");
      expect(bestand.invoiceIds).toContain(alt.id);
      expect(bestand.netAdvances).toBe(netto);
      expect(bestand.requests).toBe(35_700 - bezahlt);
      expect(bestand.receivables).toBe(0);
      if (vorLeistung) await bank.createCashInvoiceEntry("test", { invoiceId: alt.id, date: "2027-01-10", amount: 35_700 - bezahlt }, "2027-01-10");
      const schluss = await rechnungen.createDraft("test", {
        contactId: kontakt,
        issueDate: "2027-01-20",
        serviceFrom: "2027-01-20",
        serviceTo: null,
        paymentTermDays: 14,
        format: "zugferd",
        note: "",
        variant: "schluss",
        deducts: [alt.id],
        lines: [{ description: "Gesamtleistung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 }],
      });
      const fertig = await rechnungen.finalizeInvoice("test", schluss.id, kleinunternehmerStand);
      expect(fertig.advanceAccounting).toBeNull();
      const { openPositions } = await import("../auswertungen/index.ts");
      expect((await advanceReceivablesAt("2027-01-21")).receivables).toBe(vorLeistung ? 0 : 35_700 - bezahlt);
      expect((await openPositions("2027-01-21")).receivablesTotal).toBe(83_300 + (vorLeistung ? 0 : 35_700 - bezahlt));
      expect(await saldo(2027, k.erloese[1900])).toBe(-100_000);
      const { saldenliste, ledgerRange } = await import("../buchhaltung/index.ts");
      expect((await saldenliste(ledgerRange({ beginnMonat: 1 }, 2027))).find((r) => r.account === k.erhalteneAnzahlungen)?.saldo ?? 0).toBe(0);
      if (bezahlt < 35_700 && !vorLeistung)
        await bank.createCashInvoiceEntry("test", { invoiceId: alt.id, date: "2027-01-30", amount: 35_700 - bezahlt }, "2027-01-30");
      await bank.createCashInvoiceEntry("test", { invoiceId: fertig.id, date: "2027-02-01", amount: 83_300 }, "2027-02-01");
      expect(await saldo(2027, k.erloese[1900])).toBe(-100_000);
      const { computeVatFigures } = await import("../umsatzsteuer/index.ts");
      const vorjahr = await computeVatFigures({ year: 2026, month: 44 });
      const folge = await computeVatFigures({ year: 2027, month: 41 });
      expect(vorjahr.kz81).toBe(netto);
      expect(folge.kz81).toBe(100_000 - netto);
      expect(await sql`select advance_accounting from invoices where id=${alt.id}`).toEqual([{ advance_accounting: null }]);
      const { abgleichJahr } = await import("../auswertungen/index.ts");
      for (const jahr of [2026, 2027]) {
        const pruefung = await abgleichJahr(jahr, "2028-03-01");
        expect(pruefung.zeilen.filter((z) => z.journal !== z.quelle)).toEqual([]);
      }
      const storno = await rechnungen.cancelInvoice("test", fertig.id, "2027-02-12");
      expect((await openPositions("2027-02-13")).receivables.find((p) => p.id === storno.id)?.open).toBe(-83_300);
      expect(await saldo(2027, k.forderungen)).toBe(-83_300);
    },
    30_000,
  );
  it.each([
    ["SKR03", "soll"],
    ["SKR04", "ist"],
  ] as const)(
    "%s/%s: Altanzahlung nach dem Wechsel stornieren und erstatten",
    async (kr, versteuerung) => {
      await sql`update company set kontenrahmen=${kr}::kontenrahmen,versteuerung=${versteuerung}`;
      const k = ACCOUNTS[kr];
      const draft = await rechnungen.createDraft("test", {
        contactId: kontakt,
        issueDate: "2026-12-01",
        serviceFrom: null,
        serviceTo: null,
        paymentTermDays: 14,
        format: "zugferd",
        note: "",
        variant: "abschlag",
        advanceType: "anzahlung",
        lines: [{ description: "Anzahlung vor Leistung", quantity: 1000, unit: "Psch.", unitPrice: 30_000, taxRate: 1900 }],
      });
      const alt = await rechnungen.finalizeInvoice("test", draft.id, kleinunternehmerStand);
      await bank.createCashInvoiceEntry("test", { invoiceId: alt.id, date: "2026-12-12", amount: 35_700 }, "2026-12-12");
      await sql`insert into year_closings(year) values(2026)`;
      const e = await wechsel.bilanzEntwurf({ year: 2027, kind: "wechsel" }, "2028-03-01");
      await wechsel.bilanzFestschreiben(
        "test",
        {
          year: e.year,
          kind: e.kind,
          stand: e.stand,
          balances: e.balances,
          bestaetigt: true,
          corrections: [
            { bezeichnung: "Erhaltene Anzahlung", betrag: -30_000, begruendung: "Netto bereits in der EÜR des Vorjahres als Einnahme berücksichtigt." },
          ],
        },
        "2028-03-01",
      );
      const storno = await rechnungen.cancelInvoice("test", alt.id, "2027-01-20");
      const { openPositions } = await import("../auswertungen/index.ts");
      expect((await openPositions("2027-01-21")).advanceRefundsTotal).toBe(-35_700);
      expect(await saldo(2027, k.erloese[1900])).toBe(0);
      const csv =
        '"Girokonto";"DE12 1203 0000 1234 5678 90"\n\n' +
        '"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n' +
        '"01.02.27";"01.02.27";"Gebucht";"Musterbetrieb";"Musterkunde";"Erstattung Anzahlung";"Überweisung";"DE02120300000000202051";"-357,00";"";"";""\n';
      await bank.importStatement("test", { bytes: new TextEncoder().encode(csv), filename: "erstattung.csv" }, null);
      const [zahlung] = await sql`select id from bank_transactions where purpose='Erstattung Anzahlung'`;
      await bank.allocate("test", { kind: "invoice", transactionId: zahlung!.id, invoiceId: storno.id, amount: -35_700 });
      expect((await openPositions("2027-02-02")).advanceRefundsTotal).toBe(0);
      const { saldenliste, ledgerRange } = await import("../buchhaltung/index.ts");
      const salden = await saldenliste(ledgerRange({ beginnMonat: 1 }, 2027));
      expect(salden.find((r) => r.account === k.erhalteneAnzahlungen)?.saldo ?? 0).toBe(0);
      expect(salden.find((r) => r.account === k.forderungen)?.saldo ?? 0).toBe(0);
      const { computeVatFigures } = await import("../umsatzsteuer/index.ts");
      expect((await computeVatFigures({ year: 2027, month: 41 })).kz81).toBe(-30_000);
      const { einzelBilanzgewinn } = await import("../jahreserklaerung/bilanzgewinn.ts");
      expect((await einzelBilanzgewinn(2027)).gewinn).toBe(-30_000);
    },
    30_000,
  );
});
