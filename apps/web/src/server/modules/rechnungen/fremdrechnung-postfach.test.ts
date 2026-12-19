import { ACCOUNTS } from "@haben/core";
import { buildEInvoice } from "@haben/dokumente";
import { PdfError } from "@speicherstadt/pdf";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sampleDocument } from "../../../../../../packages/dokumente/src/samples.ts";
import { pdfLeser, schliessePdfLeser } from "../../pdf-leser.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { scanPdf, textPdf } from "../belege/test-text-pdf.ts";

/**
 * Übernehmen aus der Liste „Zu übernehmen“ (#660): Das Markieren läuft in der Transaktion, die bucht. Dieselbe Übernahme für
 * Rechnungen und Stornos, die ein Fremdsystem über die REST-API eingeliefert hat (#297), in SKR03 und SKR04, Ist und Soll.
 */
describe.skipIf(!testDatabaseUrl)("Ausgangsrechnung aus dem Postfach übernehmen (Postgres)", () => {
  let foreign: typeof import("./fremdrechnung.ts");
  let belege: typeof import("../belege/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let stornoModul: typeof import("./fremdstorno.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const pdf = new TextEncoder().encode("%PDF-1.7\n% Original aus dem Fremdsystem\n");

  beforeAll(async () => {
    sql = await setupTestDb();
    foreign = await import("./fremdrechnung.ts");
    belege = await import("../belege/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    stornoModul = await import("./fremdstorno.ts");
  }, 30_000);

  afterAll(async () => {
    schliessePdfLeser();
    await sql?.end();
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate inbox_outgoing, write_offs, allocations, journal_lines, journal_entries, invoice_lines, invoices, contact_versions, contacts,
      company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, skonto)
      values (1, 'Erika Mustermann', 'Lindenstraße 12', '10969', 'Berlin', 'rechnung@mustermann.example', '+49 30 1234567', '13/345/67890',
              'DE123456789', 'BE', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, 14, '[]'::jsonb)`;
    const { id } = await contacts.createContact(actor, {
      kundennummer: "",
      name: "Musterkunde GmbH",
      strasse: "Marktplatz 3",
      plz: "93047",
      ort: "Regensburg",
      land: "DE",
      email: "",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    return id;
  }

  const salden = async () =>
    Object.fromEntries(
      (await sql`select account, sum(debit - credit)::int as saldo from journal_lines group by account having sum(debit - credit) <> 0`).map((r) => [
        r.account,
        r.saldo,
      ]),
    );

  /** Wie POST /rechnungen/extern: einliefern, dann in Haben mit dem Vorschlag aus Datei und Angaben übernehmen */
  async function perApi(bytes: Uint8Array, filename: string, angaben: Record<string, unknown> | null) {
    const { row } = await belege.einliefernAusgang("api:test:Webshop", { bytes, filename }, { tokenName: "Webshop", angaben });
    const datei = { bytes, filename, mimeType: "application/pdf" };
    const proposal = await foreign.foreignInvoiceProposal(datei, angaben);
    return { eintrag: row.id, datei, proposal };
  }

  it("holt die Textebene einer Fremdrechnung nach einem Ausfall des Lesers nach", async () => {
    const { runDueTextebene } = await import("../textebene/index.ts");
    const { invoiceIdsByText } = await import("./search-volltext.ts");
    const contactId = await firma("SKR03", "soll");
    const original = textPdf(["Schornsteinfeger Wartung des Heizkessels am Standort Nordflügel"]);
    const lesen = vi.spyOn(pdfLeser().leser, "pageText").mockRejectedValueOnce(new PdfError("crashed"));
    try {
      await foreign.adoptForeignInvoice(
        actor,
        { number: "RE-42", issueDate: "2026-09-25", dueDate: "2026-10-09", contactId, taxes: [{ rate: 1900, net: 100_000, tax: 19_000 }] },
        original,
        kleinunternehmerStand,
      );
    } finally {
      lesen.mockRestore();
    }
    const [rechnung] = await sql`select id from invoices where number = 'RE-42' and status = 'final'`;
    expect(rechnung).toBeDefined();
    expect(await sql`select id from file_texts where invoice_id = ${rechnung!.id}`).toEqual([]);
    await runDueTextebene();
    expect(await invoiceIdsByText("Nordflu Heizkessel", { includeDrafts: false })).toEqual([rechnung!.id]);
  });

  it("findet die übernommene Fremdrechnung über Wortanfänge im Original-PDF (#3384)", async () => {
    const { runCommandPaletteSearch } = await import("../../functions/search-query.ts");
    const { invoiceIdsByText } = await import("./search-volltext.ts");
    const contactId = await firma("SKR03", "ist");
    const text = "Wartung Objekt Nordflügel laut Auftrag vom September";
    const eingang = await perApi(textPdf([text]), "RE-2026-0042.pdf", {
      number: "RE-2026-0042",
      issueDate: "2026-09-25",
      dueDate: "2026-10-09",
      contactId,
      taxes: [{ rate: 1900, net: 100_000, tax: 19_000 }],
    });
    expect(await sql`select invoice_id from file_texts where invoice_id is not null`).toEqual([]);
    const { id } = await foreign.adoptForeignInvoiceFile(actor, { ...eingang.proposal, contactId }, eingang.datei, kleinunternehmerStand, (tx, id) =>
      belege.markOutgoingAdopted(actor, eingang.eintrag, id, tx),
    );
    const suche = await runCommandPaletteSearch("nordflu obj", "steuerberatung");
    expect(suche.invoices.hits).toMatchObject([{ id, fundstelle: `PDF: ${text}` }]);
    expect(await invoiceIdsByText("Objekt Nord", { includeDrafts: true })).toEqual([id]);
    expect(await invoiceIdsByText("flügel", { includeDrafts: false })).toEqual([]);
    expect(await sql`select actor from audit_log where table_name = 'file_texts' and new_value ->> 'invoice_id' = ${id}`).toEqual([{ actor }]);
    await expect(sql`delete from invoices where id = ${id}`).rejects.toThrow(/festgeschrieben/i);
    expect(await sql`select text from file_texts where invoice_id = ${id}`).toEqual([{ text }]);
  });

  it("übernimmt einen Scan ohne Textebene und merkt ihn als bearbeitet", async () => {
    const contactId = await firma("SKR04", "soll");
    const { id } = await foreign.adoptForeignInvoice(
      actor,
      { number: "SCAN-1", issueDate: "2026-09-25", dueDate: "2026-10-09", contactId, taxes: [{ rate: 1900, net: 100_000, tax: 19_000 }] },
      scanPdf(),
      kleinunternehmerStand,
    );
    expect(await sql`select text from file_texts where invoice_id = ${id}`).toEqual([{ text: null }]);
  });

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "soll"],
    ["SKR03", "ist"],
    ["SKR04", "ist"],
  ] as const)(
    "%s, %s: per REST-API eingelieferte Rechnung und Storno übernehmen, gebucht wie beim Upload",
    async (kontenrahmen, versteuerung) => {
      const contactId = await firma(kontenrahmen, versteuerung);
      const a = ACCOUNTS[kontenrahmen];

      // PDF ohne E-Rechnung: Die Angaben aus der API stehen im Vorschlag, der Nutzer bestätigt sie nur noch
      const ohneXml = await perApi(pdf, "SHOP-1001.pdf", {
        number: "SHOP-1001",
        issueDate: "2026-09-25",
        dueDate: "2026-10-09",
        contactId,
        taxes: [{ rate: 1900, net: 400_000, tax: 76_000 }],
      });
      expect(ohneXml.proposal).toMatchObject({ number: "SHOP-1001", contactId, taxes: [{ rate: 1900, net: 400_000, tax: 76_000 }] });
      const { id: shop } = await foreign.adoptForeignInvoiceFile(actor, { ...ohneXml.proposal, contactId }, ohneXml.datei, kleinunternehmerStand, (tx, id) =>
        belege.markOutgoingAdopted(actor, ohneXml.eintrag, id, tx),
      );
      expect(await salden()).toEqual({
        [a.forderungen]: 476_000,
        [a.erloese[1900]]: -400_000,
        [versteuerung === "ist" ? a.ustNichtFaellig[1900] : a.ust[1900]]: -76_000,
      });

      // ZUGFeRD-Rechnung und ihr Storno über denselben Weg: danach heben sie sich auf
      const rechnungPdf = (await buildEInvoice(sampleDocument())).pdf;
      const stornoPdf = (await buildEInvoice({ ...sampleDocument({ kind: "storno" }), corrects: { number: "2026-034", issueDate: "2026-10-02" } })).pdf;
      const rechnung = await perApi(rechnungPdf, "2026-034.pdf", null);
      const { id: rechnungId } = await foreign.adoptForeignInvoiceFile(
        actor,
        { ...rechnung.proposal, contactId },
        rechnung.datei,
        kleinunternehmerStand,
        (tx, id) => belege.markOutgoingAdopted(actor, rechnung.eintrag, id, tx),
      );
      // Gegenrechnung: 14.629,90 € netto zu 19 % aus sampleDocument, USt 2.779,68 €, Forderung 17.409,58 € (§ 12 Abs. 1 UStG)
      expect(await salden()).toEqual({
        [a.forderungen]: 476_000 + 1_740_958,
        [a.erloese[1900]]: -400_000 - 1_462_990,
        [versteuerung === "ist" ? a.ustNichtFaellig[1900] : a.ust[1900]]: -76_000 - 277_968,
      });
      const storno = await perApi(stornoPdf, "2026-035.pdf", null);
      expect(storno.proposal.cancels).toMatchObject({ invoiceId: rechnungId, problem: null });
      const { id: stornoId } = await stornoModul.adoptForeignCancellationFile(
        actor,
        { invoiceId: rechnungId, number: storno.proposal.number, issueDate: storno.proposal.issueDate },
        storno.datei,
        (tx, id) => belege.markOutgoingAdopted(actor, storno.eintrag, id, tx),
      );
      expect(await salden()).toEqual({
        [a.forderungen]: 476_000,
        [a.erloese[1900]]: -400_000,
        [versteuerung === "ist" ? a.ustNichtFaellig[1900] : a.ust[1900]]: -76_000,
      });
      const stand = await sql`select status, invoice_id, herkunft from inbox_outgoing order by filename`;
      expect(await sql`select source from file_texts where invoice_id = ${stornoId}`).toEqual([{ source: "pdf-textebene" }]);
      expect(stand).toEqual([
        { status: "uebernommen", invoice_id: rechnungId, herkunft: "api" },
        { status: "uebernommen", invoice_id: stornoId, herkunft: "api" },
        { status: "uebernommen", invoice_id: shop, herkunft: "api" },
      ]);
    },
    60_000,
  );

  it("Verwerfen während des Übernehmens derselben Datei verklemmt sich nicht", async () => {
    await leeren(sql)`truncate inbox_outgoing, journal_lines, journal_entries, invoice_lines, invoices, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, skonto)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'soll', 'SKR03', 14, '[]'::jsonb)`;
    const { id: contactId } = await contacts.createContact(actor, {
      kundennummer: "",
      name: "Bäckerei Kranz",
      strasse: "Marktplatz 3",
      plz: "93047",
      ort: "Regensburg",
      land: "DE",
      email: "",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const [eintrag] = await sql`insert into inbox_outgoing (sha256, filename, mime_type, size, sender, subject)
      values (${"a".repeat(64)}, 'VK-1.pdf', 'application/pdf', 1, 'shop@example.com', 'VK-1') returning id`;

    let verwerfen: Promise<PromiseSettledResult<boolean>[]> | undefined;
    const uebernehmen = foreign.adoptForeignInvoice(
      actor,
      { number: "VK-1", issueDate: "2026-09-25", dueDate: "2026-10-09", contactId, taxes: [{ rate: 1900, net: 10_000, tax: 1_900 }] },
      pdf,
      kleinunternehmerStand,
      null,
      async (tx, invoiceId) => {
        // Gebucht ist schon, markiert noch nicht: Jetzt verwirft ein zweites Fenster dieselbe Datei
        verwerfen = Promise.allSettled([belege.discardOutgoing("zweites-fenster", eintrag!.id)]);
        for (let i = 0; i < 500; i++) {
          const [w] = await sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
          if (w!.n > 0) break;
          await new Promise((r) => setTimeout(r, 10));
        }
        await belege.markOutgoingAdopted(actor, eintrag!.id, invoiceId, tx);
      },
    );
    const [erst] = await Promise.allSettled([uebernehmen]);
    const [zweit] = await verwerfen!;
    const grund = (r: PromiseSettledResult<unknown>) =>
      r.status === "fulfilled" ? "ok" : String((r.reason as { cause?: Error }).cause?.message ?? (r.reason as Error).message);
    expect([grund(erst!), grund(zweit!)]).toEqual(["ok", "ok"]);
    const [stand] = await sql`select status from inbox_outgoing where id = ${eintrag!.id}`;
    expect(stand!.status).toBe("uebernommen");
  }, 30_000);
});
