import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** Welche abgegebene Meldung die Rücknahme (#3969) ändert, je Steuerfall; erwartet ist die Kennzahl der Voranmeldung davor und danach */
describe.skipIf(!testDatabaseUrl)("Rücknahme und abgegebene Meldungen je Steuerfall (Postgres)", () => {
  let r: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let folgen: typeof import("./ruecknahme-folgen.ts");
  let vat: typeof import("./index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const pdf = new TextEncoder().encode("%PDF-1.7\n% Original\n");
  beforeAll(async () => {
    sql = await setupTestDb();
    r = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    folgen = await import("./ruecknahme-folgen.ts");
    vat = await import("./index.ts");
  }, 120_000);
  afterAll(async () => {
    await sql?.end();
  });
  async function firma(art: string, ku = false) {
    await leeren(sql)`truncate invoice_withdrawals, seals, zm_submissions, vat_returns, year_closings, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, skonto, kleinunternehmer)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', ${art}, 'SKR03', 14, '[]'::jsonb, ${ku})`;
  }
  async function kunde(land = "DE", ustId = "") {
    return contacts.createContact(actor, {
      kundennummer: "",
      name: "Falsch",
      strasse: "Marktplatz 3",
      plz: land === "DE" ? "93047" : "1010",
      ort: "Ort",
      land,
      email: "",
      ustId,
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
  }
  const faelle: [string, string, boolean, string, string, Record<string, unknown>, string][] = [
    ["Soll", "soll", false, "DE", "", { taxTreatment: "steuerfrei", exemptionReason: "Steuerfrei nach § 4 Nr. 21 UStG" }, "kz48"],
    ["Ist", "ist", false, "DE", "", { taxTreatment: "steuerfrei", exemptionReason: "Steuerfrei nach § 4 Nr. 21 UStG" }, "kz48"],
    ["Ausfuhr Soll", "soll", false, "CH", "", { taxTreatment: "ausfuhr" }, "kz43"],
    ["Kleinunternehmer", "ist", true, "DE", "", { taxTreatment: "kleinunternehmer" }, "kz48"],
    ["Reverse Charge Ist", "ist", false, "AT", "ATU12345678", { taxTreatment: "reverse_charge" }, "kz21"],
    ["ig Lieferung Ist", "ist", false, "AT", "ATU12345678", { taxTreatment: "ig_lieferung" }, "kz41"],
    ["Drittland Ist", "ist", false, "CH", "", { taxTreatment: "drittland" }, "kz45"],
  ];
  it.each(faelle)(
    "%s: nennt die abgegebene Voranmeldung, deren Kennzahl die Rücknahme ändert",
    async (_n, art, ku, land, ustId, over, kz) => {
      await firma(art, ku);
      const k = await kunde(land, ustId);
      const { id } = await r.adoptForeignInvoice(
        actor,
        {
          number: "EX-17",
          issueDate: "2026-09-25",
          dueDate: "2026-10-09",
          serviceFrom: "2026-09-13",
          serviceTo: "2026-09-13",
          contactId: k.id,
          taxes: [{ rate: 0, net: 40_000, tax: 0 }],
          ...over,
        } as never,
        pdf,
        kleinunternehmerStand,
      );
      const sept = { year: 2026, month: 9 };
      await sql`insert into vat_returns (year, month, status, kz81, kz86, kz66, kz83, sent_at) values (2026, 9, 'sent', 0, 0, 0, 0, now())`;
      const wert = async () => ((await vat.computeVatFigures(sept)) as never as Record<string, number>)[kz];
      expect(await wert()).toBe(40_000);
      const rechnung = (await r.getInvoice(id))!.invoice;
      const genannt = (await folgen.ruecknahmeFolgen(actor, rechnung)).voranmeldungen;
      await r.withdrawForeignInvoice(actor, id);
      expect(await wert()).toBe(0);
      expect(genannt).toEqual([{ ...sept, umsatzsteuer: 0, vorsteuer: 0 }]);
    },
    60_000,
  );

  it("zurückgenommen: kein Hinweis mehr, sie in der Voranmeldung nachzutragen", async () => {
    await firma("soll");
    const k = await kunde();
    await sql`insert into vat_returns (year, month, status, kz81, kz86, kz66, kz83, sent_at) values (2026, 9, 'sent', 0, 0, 0, 0, '2026-10-01T10:00:00Z')`;
    const { id } = await r.adoptForeignInvoice(
      actor,
      {
        number: "EX-17",
        issueDate: "2026-10-02",
        dueDate: "2026-10-16",
        serviceFrom: "2026-09-28",
        serviceTo: "2026-09-28",
        contactId: k.id,
        taxes: [{ rate: 1900, net: 10_000, tax: 1_900 }],
      },
      pdf,
      kleinunternehmerStand,
    );
    expect(await r.leistungsmonatHinweisFuer((await r.getInvoice(id))!.invoice)).toContain("09/2026");
    await r.withdrawForeignInvoice(actor, id);
    expect(await r.leistungsmonatHinweisFuer((await r.getInvoice(id))!.invoice)).toBeNull();
  }, 60_000);

  it("nennt die ZM nicht, wenn sie vor der Übernahme abgegeben ist und den Kunden gar nicht enthält", async () => {
    await firma("soll");
    const k = await kunde("AT", "ATU12345678");
    await sql`insert into zm_submissions (year, month, berichtigt, zeilen, kind, ok, code, message, request_xml, response_xml, server_response_xml)
      values (2026, 43, false, ${JSON.stringify([{ ustId: "ATU87654321", art: "S", betrag: 10_000 }])}::text::jsonb, 'send', true, 0, '', '', '', '')`;
    const { id } = await r.adoptForeignInvoice(
      actor,
      {
        number: "EX-17",
        issueDate: "2026-09-25",
        dueDate: "2026-10-09",
        serviceFrom: "2026-09-13",
        serviceTo: "2026-09-13",
        contactId: k.id,
        taxTreatment: "reverse_charge",
        taxes: [{ rate: 0, net: 40_000, tax: 0 }],
      },
      pdf,
      kleinunternehmerStand,
    );
    expect((await folgen.ruecknahmeFolgen(actor, (await r.getInvoice(id))!.invoice)).zm).toEqual([]);
  }, 60_000);

  it("Ist, § 4: fragt beim Zurücknehmen nach der abgegebenen Voranmeldung", async () => {
    await firma("ist");
    const k = await kunde();
    const { id } = await r.adoptForeignInvoice(
      actor,
      {
        number: "EX-17",
        issueDate: "2026-09-25",
        dueDate: "2026-10-09",
        contactId: k.id,
        taxTreatment: "steuerfrei",
        exemptionReason: "Steuerfrei nach § 4 Nr. 21 UStG",
        taxes: [{ rate: 0, net: 40_000, tax: 0 }],
      },
      pdf,
      kleinunternehmerStand,
    );
    await sql`insert into vat_returns (year, month, status, kz81, kz86, kz48, kz66, kz83, sent_at) values (2026, 9, 'sent', 0, 0, 40000, 0, 0, now())`;
    expect(
      await vat.mitVoranmeldungFrage([], async () => {
        await r.withdrawForeignInvoice(actor, id);
        return { status: "zurueckgenommen" };
      }),
    ).toMatchObject({ status: "voranmeldung" });
  }, 60_000);
});
