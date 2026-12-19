import { ACCOUNTS } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

describe.skipIf(!testDatabaseUrl)("Umsatzsteuer auf offene Posten beim EÜR-Wechsel (#418)", () => {
  let sql: postgres.Sql;
  beforeAll(async () => {
    sql = await setupTestDb();
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate accounting_transitions,year_closings,annual_submissions,seals,audit_log,company,invoices,invoice_number_counters,contacts,documents,journal_entries,bank_accounts,cash_entries cascade`;
    await sql`insert into company(id,name,strasse,plz,ort,email,telefon,steuernummer,bundesland,iban,rechtsform,kontenrahmen,versteuerung)
   values(1,'Musterbetrieb','Musterstraße 1','93047','Regensburg','rechnung@example.com','0941 1','198/113/10010','BY','DE89370400440532013000','einzelunternehmen','SKR03','soll')`;
  });
  it.each([
    ["SKR03", "ist"],
    ["SKR03", "soll"],
    ["SKR04", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "%s/%s: Brutto-OPOS und Steuerbestände getrennt übernehmen, Zahlungen ohne zweiten Gewinn",
    async (kr, versteuerung) => {
      await sql`update company set kontenrahmen=${kr}::kontenrahmen,versteuerung=${versteuerung}`;
      const k = ACCOUNTS[kr];
      const invoices = await import("../rechnungen/index.ts");
      const docs = await import("../belege/index.ts");
      const bank = await import("../bank/index.ts");
      const wechsel = await import("./index.ts");
      const { euerForYear } = await import("../auswertungen/index.ts");
      const { computeVatFigures } = await import("../umsatzsteuer/index.ts");
      const { einzelBilanzgewinn } = await import("../jahreserklaerung/bilanzgewinn.ts");
      const { ledgerRange, saldenliste } = await import("../buchhaltung/index.ts");
      const [kontakt] = await sql`insert into contacts(name,strasse,plz,ort) values('Musterkunde','Hafenallee 3','28217','Bremen') returning id`;
      const draft = await invoices.createDraft("test", {
        contactId: kontakt!.id,
        issueDate: "2025-12-01",
        serviceFrom: "2025-12-01",
        serviceTo: null,
        paymentTermDays: 14,
        format: "zugferd",
        note: "",
        lines: [{ description: "Erbrachte Leistung", quantity: 1000, unit: "Psch.", unitPrice: 10_000, taxRate: 1900 }],
      });
      const invoice = await invoices.finalizeInvoice("test", draft.id, kleinunternehmerStand);
      const { id: beleg } = await docs.uploadDocument("test", { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), filename: "muster.jpg" });
      await docs.updateDocument("test", beleg, {
        supplierName: "Musterlieferant",
        supplierUstId: "",
        invoiceNumber: "MUSTER-1",
        documentDate: "2025-12-02",
        dueDate: null,
        payment: "bank",
        note: "",
        amounts: [{ taxRate: 1900, net: 4_000, tax: 760 }],
        positions: [{ category: "edv", taxRate: 1900, net: 4_000 }],
        reverseCharge: null,
      });
      await docs.bookDocument("test", beleg);
      expect((await euerForYear(2025)).gewinn).toBe(0);
      const vatVorher = await computeVatFigures({ year: 2025, month: 44 });
      expect(vatVorher.kz81).toBe(versteuerung === "ist" ? 0 : 10_000);
      expect(vatVorher.kz66).toBe(760);
      await sql`insert into year_closings(year) values(2025)`;
      const e = await wechsel.bilanzEntwurf({ year: 2026, kind: "wechsel" }, "2026-12-12");
      const ust = versteuerung === "ist" ? k.ustNichtFaellig[1900] : k.ust[1900];
      const vorsteuer = k.vorsteuer[1900];
      expect(e.balances.find((r) => r.account === k.forderungen)?.saldo).toBe(11_900);
      expect(e.balances.find((r) => r.account === k.verbindlichkeiten)?.saldo).toBe(-4_760);
      expect(e.balances.find((r) => r.account === ust)?.saldo).toBe(-1_900);
      expect(e.balances.find((r) => r.account === vorsteuer)?.saldo).toBe(760);
      await wechsel.bilanzFestschreiben(
        "test",
        {
          year: e.year,
          kind: e.kind,
          stand: e.stand,
          balances: e.balances,
          bestaetigt: true,
          corrections: [
            { bezeichnung: "Offene Kundenforderung brutto", betrag: 11_900, begruendung: "2025 noch kein Zufluss und keine EÜR-Einnahme." },
            { bezeichnung: "Offene Lieferantenschuld brutto", betrag: -4_760, begruendung: "2025 noch kein Abfluss und keine EÜR-Ausgabe." },
            {
              bezeichnung: "Umsatzsteuerbestand zur Forderung",
              betrag: -1_900,
              begruendung: "Steuerbestand ist noch nicht bezahlt und verhindert eine doppelte Betriebseinnahme.",
            },
            {
              bezeichnung: "Vorsteuerbestand zum Lieferantenbeleg",
              betrag: 760,
              begruendung: "Vorsteuer bereits abziehbar, aber noch nicht bezahlt und nicht in der EÜR abgezogen.",
            },
          ],
        },
        "2026-12-12",
      );
      expect((await einzelBilanzgewinn(2026)).gewinn).toBe(6_000);
      await bank.createCashInvoiceEntry("test", { invoiceId: invoice.id, date: "2026-01-20", amount: 11_900 }, "2026-12-12");
      const csv =
        '"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n' +
        '"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n' +
        '"25.01.26";"25.01.26";"Gebucht";"Musterbetrieb";"Musterlieferant";"MUSTER-1";"Ausgang";"DE02100100100006820101";"-47,60";"";"";""\n';
      await bank.importStatement("test", { bytes: new TextEncoder().encode(csv), filename: "musterdaten.csv" }, null);
      const [tx] = await sql`select id from bank_transactions`;
      await bank.allocate("test", { kind: "document", transactionId: tx!.id, documentId: beleg, amount: -4_760 });
      const salden = await saldenliste(ledgerRange({ beginnMonat: 1 }, 2026));
      expect(salden.find((r) => r.account === k.forderungen)?.saldo ?? 0).toBe(0);
      expect(salden.find((r) => r.account === k.verbindlichkeiten)?.saldo ?? 0).toBe(0);
      const gewinn = await einzelBilanzgewinn(2026);
      expect(gewinn.jahresergebnis).toBe(0);
      expect(gewinn.uebergang).toBe(6_000);
      expect(gewinn.gewinn).toBe(6_000);
      expect((await euerForYear(2025)).gewinn).toBe(0);
      const vatNachher = await computeVatFigures({ year: 2026, month: 41 });
      expect(vatNachher.kz81).toBe(versteuerung === "ist" ? 10_000 : 0);
      expect(vatNachher.kz66).toBe(0);
      expect((await einzelBilanzgewinn(2027)).uebergang).toBe(0);
    },
    30_000,
  );
});
