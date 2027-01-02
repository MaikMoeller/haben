import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** Was eine zurückgenommene Übernahme (#3969) an abgegebenen Meldungen ändert, vor der Rücknahme und danach */
describe.skipIf(!testDatabaseUrl)("Folgen der Rücknahme für Voranmeldung und ZM (Postgres)", () => {
  let r: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let folgen: typeof import("./ruecknahme-folgen.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const pdf = new TextEncoder().encode("%PDF-1.7\n% Original\n");
  const FALSCH = "ATU12345678";
  const RICHTIG = "ATU87654321";

  beforeAll(async () => {
    sql = await setupTestDb();
    r = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    folgen = await import("./ruecknahme-folgen.ts");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(sql)`truncate invoice_withdrawals, seals, zm_submissions, vat_returns, year_closings, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, skonto)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'soll', 'SKR03', 14, '[]'::jsonb)`;
  });

  async function uebernehmen(ustId: string, steuerfrei = true) {
    const kunde = await contacts.createContact(actor, {
      kundennummer: "",
      name: `Kunde ${ustId}`,
      strasse: "Marktplatz 3",
      plz: "1010",
      ort: "Wien",
      land: "AT",
      email: "",
      ustId,
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const { id } = await r.adoptForeignInvoice(
      actor,
      {
        number: "EX-17",
        issueDate: "2026-09-25",
        dueDate: "2026-10-09",
        serviceFrom: "2026-09-13",
        serviceTo: "2026-09-13",
        contactId: kunde.id,
        taxes: steuerfrei ? [{ rate: 0, net: 40_000, tax: 0 }] : [{ rate: 1900, net: 10_000, tax: 1_900 }],
        ...(steuerfrei && { taxTreatment: "reverse_charge" as const }),
      },
      pdf,
      kleinunternehmerStand,
    );
    return (await r.getInvoice(id))!.invoice;
  }
  const zmAbgegeben = (berichtigt: boolean, zeilen: object[]) =>
    sql`insert into zm_submissions (year, month, berichtigt, zeilen, kind, ok, code, message, request_xml, response_xml, server_response_xml)
      values (2026, 43, ${berichtigt}, ${JSON.stringify(zeilen)}::text::jsonb, 'send', true, 0, '', '', '', '')`;
  const voranmeldungAbgegeben = () => sql`insert into vat_returns (year, month, status, kz81, kz86, kz66, kz83, sent_at)
    values (2026, 9, 'sent', 10000, 0, 0, 1900, now())`;
  const buchungen = async () => (await sql`select count(*)::int as n from journal_entries`)[0]!.n;

  it("nennt ohne abgegebene Meldung nichts und bucht beim Prüfen nichts", async () => {
    const rechnung = await uebernehmen(FALSCH);
    const vorher = await buchungen();
    expect(await folgen.ruecknahmeFolgen(actor, rechnung)).toEqual({ voranmeldungen: [], zm: [] });
    expect(await buchungen()).toBe(vorher);
    expect(await r.ruecknahmeVon(rechnung.id)).toBeNull();
  });

  it("nennt die abgegebene Voranmeldung, auch wenn die Prüfung zweimal läuft", async () => {
    const rechnung = await uebernehmen(FALSCH, false);
    await voranmeldungAbgegeben();
    for (let i = 0; i < 2; i++) {
      expect(await folgen.ruecknahmeFolgen(actor, rechnung)).toEqual({
        voranmeldungen: [{ year: 2026, month: 9, umsatzsteuer: -1_900, vorsteuer: 0 }],
        zm: [],
      });
    }
    expect(await folgen.zmBerichtigungOffen(rechnung)).toEqual([]);
  });

  it("nennt die abgegebene ZM, bis sie berichtigt ist, auch nach der neuen Übernahme", async () => {
    const rechnung = await uebernehmen(FALSCH);
    await zmAbgegeben(false, [{ ustId: FALSCH, art: "S", betrag: 40_000 }]);
    const quartal = [{ year: 2026, month: 43 }];
    expect((await folgen.ruecknahmeFolgen(actor, rechnung)).zm).toEqual(quartal);
    await r.withdrawForeignInvoice(actor, rechnung.id, "falscher Kunde");
    expect(await folgen.zmBerichtigungOffen(rechnung)).toEqual(quartal);
    await uebernehmen(RICHTIG);
    expect(await folgen.zmBerichtigungOffen(rechnung)).toEqual(quartal);
    await zmAbgegeben(true, [
      { ustId: FALSCH, art: "S", betrag: 0 },
      { ustId: RICHTIG, art: "S", betrag: 40_000 },
    ]);
    expect(await folgen.zmBerichtigungOffen(rechnung)).toEqual([]);
  });

  it("nennt die ZM nicht, wenn derselbe Kunde neu übernommen ist", async () => {
    const rechnung = await uebernehmen(FALSCH);
    await zmAbgegeben(false, [{ ustId: FALSCH, art: "S", betrag: 40_000 }]);
    await r.withdrawForeignInvoice(actor, rechnung.id);
    await uebernehmen(FALSCH);
    expect(await folgen.zmBerichtigungOffen(rechnung)).toEqual([]);
  });

  it("nennt beim abgeschlossenen Jahr den Grund statt der Folgen", async () => {
    const rechnung = await uebernehmen(FALSCH);
    await sql`insert into year_closings (year) values (2026)`;
    expect(await r.ruecknahmeProblem(rechnung)).toContain("2026");
    await expect(folgen.ruecknahmeFolgen(actor, rechnung)).rejects.toThrow("2026");
  });
});
