import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

vi.mock("../../../lib/land.ts", async () => {
  const { LAND_DE } = await import("@haben/core");
  return { land: { ...LAND_DE, inland: "NL" } };
});

const actor = "land-rechnung-test";
const inlandSperre = "Reverse Charge gilt nur für Kunden im EU-Ausland";

describe.skipIf(!testDatabaseUrl)("Installationsland bei Ausgangsrechnungen (Postgres)", () => {
  let sql: postgres.Sql;
  let rechnungen: typeof import("./index.ts");
  let rechnungId: string;

  const leistungsortSperre = "Der tatsächliche Leistungsort passt nicht zur gewählten EU-/Drittland-Behandlung";
  const reverseCharge = (contactId: string) => ({
    contactId,
    issueDate: "2026-09-30",
    taxTreatment: "reverse_charge" as const,
    taxDetails: {
      exemption: null,
      ancillary: null,
      foreignPlace: { country: "NL", noForeignVat: true },
      assetDisposal: false,
    },
    lines: [{ description: "Beratung", quantity: 1000, unit: "Std.", unitPrice: 100_00, taxRate: 0 as const }],
  });

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into company (id, name, strasse, plz, ort, email, ust_id, iban, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '10115', 'Testort', 'rechnung@example.com', 'DE123456789', 'DE89370400440532013000', 'soll', 'SKR04')`;
    const [kontakt] = await sql`insert into contacts (name, land, strasse, plz, ort, ust_id)
      values ('Beispielkunde', 'NL', 'Voorbeeldstraat 3', '1012 AB', 'Amsterdam', 'NL123456789B01') returning id`;
    rechnungen = await import("./index.ts");
    const rechnung = await rechnungen.createDraft(actor, {
      contactId: kontakt!.id,
      issueDate: "2026-09-30",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      taxTreatment: "reverse_charge",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Std.", unitPrice: 100_00, taxRate: 0 }],
    });
    rechnungId = rechnung.id;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("übergibt das Installationsland bei der Prüfung vor dem Festschreiben", async () => {
    expect(await rechnungen.finalizeIssues(rechnungId)).toEqual([inlandSperre]);
  });

  it("prüft Leistungsort und Kundenland im Angebot gegen das Installationsland", async () => {
    const { invoice } = (await rechnungen.getInvoice(rechnungId))!;
    const angebot = await rechnungen.createQuoteDraft(actor, {
      ...reverseCharge(invoice.contactId!),
      validUntil: "2026-10-30",
      serviceFrom: null,
      serviceTo: null,
      note: "",
    });
    expect(await rechnungen.quoteIssues(angebot.id)).toEqual([leistungsortSperre, inlandSperre]);
  });

  it("prüft Leistungsort und Kundenland in der freien Auftragsbestätigung gegen das Installationsland", async () => {
    const { invoice } = (await rechnungen.getInvoice(rechnungId))!;
    const eingabe = rechnungen.orderConfirmationInputSchema.parse(reverseCharge(invoice.contactId!));
    await expect(rechnungen.createOrderConfirmation(actor, eingabe, "2026-09-30", { id: crypto.randomUUID() })).rejects.toThrow(
      `${leistungsortSperre} · ${inlandSperre}`,
    );
  });

  it("übergibt das Installationsland bei der endgültigen Dokumenterstellung", async () => {
    const { withActor } = await import("../../db/actor.ts");
    const { loadCompany } = await import("../stammdaten/index.ts");
    const { buyerFrom, draftSeller } = await import("./invoice-document.ts");
    const { renderFinal } = await import("./invoice-finalize-render.ts");
    const { invoiceTotalsById } = await import("./invoice-taxes.ts");
    // finalizeIssues hält den Beleg vorher an. Der Renderpfad prüft beim Erzeugen des Dokuments eigenständig.
    const erzeugen = withActor(actor, async (tx) => {
      const { invoice, lines, contact } = (await rechnungen.getInvoice(rechnungId, tx))!;
      const company = await loadCompany(tx);
      const totals = (await invoiceTotalsById([rechnungId], tx)).get(rechnungId)!;
      return renderFinal(tx, invoice, lines, null, totals, {
        seller: await draftSeller(tx, company, invoice),
        buyer: buyerFrom(contact!),
        number: "RE-1",
        reference: null,
        company,
      });
    });
    await expect(erzeugen).rejects.toThrow(inlandSperre);
  });
});
