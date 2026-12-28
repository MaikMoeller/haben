import { girocodePayload } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { GIROCODE, qrPdf } from "./test-girocode.ts";
import { contactInput, grundstand, KONTAKT_IBAN, RECHNUNG_IBAN } from "./test-iban-beleg.ts";
import { mitKontierung } from "./test-kontierung.ts";

declare const Bun: { Image: new (bytes: Uint8Array) => { jpeg(): { bytes(): Promise<Uint8Array> } } };

const actor = "test-user";
const link = "https://example.org/rechnung";
const vorschlag = { iban: RECHNUNG_IBAN, name: "Netzwerk Hosting GmbH", amount: 11990, text: "Kunde 4711" };

describe.skipIf(!testDatabaseUrl)("GiroCode am Beleg ohne KI (#4305)", () => {
  let sql: postgres.Sql;
  let documents: typeof import("./documents.ts");
  let lieferant: typeof import("./lieferantenvorschlag.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./documents.ts");
    lieferant = await import("./lieferantenvorschlag.ts");
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => grundstand(sql));

  it.each(["beschädigt", "Scan"])("fragt die Seitenzahl für Text und GiroCode nur einmal ab (%s)", async (fall) => {
    const { pdfDienst } = await import("./pdf-dienst.ts");
    using seiten = vi.spyOn(pdfDienst().leser, "pageCount");
    const bytes = fall === "Scan" ? qrPdf(GIROCODE) : Buffer.from("%PDF-1.4\n% re47\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
    // Mitgelieferter Suchtext spart die separate Indizierung. Übrig bleiben Rechnungserkennung und GiroCode.
    const { id } = await documents.uploadDocument(actor, { filename: "postfach.pdf", bytes }, { ocrText: "Rechnung 4711" });
    expect((await documents.getDocument(id))?.document.statedGross).toBe(fall === "Scan" ? 11990 : null);
    expect(seiten).toHaveBeenCalledTimes(1);
  });

  it("findet den Code auch auf der letzten PDF-Seite nach einem Link und legt nur Vorschläge ab", async () => {
    const { id } = await documents.uploadDocument(actor, { filename: "rechnung.pdf", bytes: qrPdf(link, GIROCODE) });
    const gelesen = await documents.getDocument(id);
    expect(gelesen?.document).toMatchObject({ statedGross: 11990, extraction: { girocode: vorschlag }, supplierContactId: null });
    expect(gelesen?.amounts).toEqual([]);
    expect(await lieferant.supplierSuggestion(id)).toMatchObject({ iban: { source: "girocode", iban: RECHNUNG_IBAN, valid: true } });
  });

  it("liest das Foto, warnt vor der abweichenden IBAN und belässt Kontakt und Überweisung unverändert", async () => {
    const { mitPdf } = await import("../../pdf-leser.ts");
    const { createContact } = await import("../stammdaten/contacts.ts");
    const { kiIbanAbweichung } = await import("./ki-iban-abgleich.ts");
    const bank = await import("../bank/index.ts");
    const bild = await mitPdf(qrPdf(GIROCODE), 5000, (leser, quelle, signal) => leser.pageImage(quelle, 1, { longestEdge: 1200, format: "png", signal }));
    const bytes = await new Bun.Image(bild.bytes).jpeg().bytes();
    const { id } = await documents.uploadDocument(actor, { filename: "foto.jpg", bytes });
    expect((await documents.getDocument(id))?.document).toMatchObject({ statedGross: 11990, extraction: { girocode: vorschlag } });
    const kontakt = contactInput(KONTAKT_IBAN);
    const { id: contactId } = await createContact(actor, kontakt);
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: kontakt.name,
        supplierUstId: "",
        supplierContactId: contactId,
        invoiceNumber: "R-123",
        documentDate: "2026-09-14",
        dueDate: null,
        category: "werbung",
        payment: "bank",
        note: "",
        amounts: [{ taxRate: 1900, net: 10000, tax: 1900 }],
      }),
    );
    expect(await kiIbanAbweichung(id)).toMatchObject({ kontaktIbans: [KONTAKT_IBAN], geleseneIban: RECHNUNG_IBAN, ausGirocode: true });
    await documents.bookDocument(actor, id);
    expect((await bank.transferCandidates())[0]).toMatchObject({ iban: KONTAKT_IBAN, ibanSource: "kontakt", ibanDecisionNeeded: false });
    const zahlung = await bank.belegGirocode(id, "2026-09-16");
    expect(zahlung).toMatchObject({ iban: KONTAKT_IBAN, open: 11900, problem: null });
    expect(zahlung?.varianten[0]?.remittance).not.toContain(vorschlag.text);
    const { cancelDocument, reenterDocument } = await import("./cancellation.ts");
    await cancelDocument(actor, id, { reason: "Falsche Kategorie" }, "2026-10-05");
    const neu = await reenterDocument(actor, id);
    expect(await kiIbanAbweichung(neu)).toMatchObject({ geleseneIban: RECHNUNG_IBAN, ausGirocode: true });
  });

  it.each([
    ["100000000.00", 10_000_000_000],
    ["100000000.01", null],
  ] as const)("lässt das Gesamt bei EUR%s speicherbar", async (euro, erwartet) => {
    const { id } = await documents.uploadDocument(actor, { filename: "hoch.pdf", bytes: qrPdf(GIROCODE.replace("119.90", euro)) });
    const doc = (await documents.getDocument(id))!.document;
    expect(doc.statedGross).toBe(erwartet);
    expect(doc.extraction?.girocode).toMatchObject({ amount: Number(euro.replace(".", "")) });
  });

  it("findet den GiroCode neben einem Zahlungslink auf derselben Seite", async () => {
    const { girocodeLesen } = await import("./girocode-lesen.ts");
    for (const paar of [
      [link, GIROCODE],
      [GIROCODE, link],
    ]) {
      expect(await girocodeLesen(qrPdf(paar), "pdf")).toEqual(vorschlag);
    }
  });

  it("schlägt auch das eigene Konto mit abweichendem Kontoinhaber nicht vor", async () => {
    await sql`update company set iban = ${RECHNUNG_IBAN}, kontoinhaber = ${vorschlag.name} where id = 1`;
    const { id } = await documents.uploadDocument(actor, { filename: "eigen.pdf", bytes: qrPdf(GIROCODE) });
    expect((await documents.getDocument(id))?.document).toMatchObject({ statedGross: null, extraction: null });
  });

  it("erkennt den eigenen Haben-Code auch mit geschütztem Leerzeichen im Firmennamen", async () => {
    const name = "Netzwerk Hosting\u00a0GmbH";
    await sql`update company set iban = ${RECHNUNG_IBAN}, name = ${name} where id = 1`;
    const code = girocodePayload({ name, iban: RECHNUNG_IBAN, amount: 11990, text: "Rechnung 4711" })!;
    const { id } = await documents.uploadDocument(actor, { filename: "scan.pdf", bytes: qrPdf(code) });
    expect((await documents.getDocument(id))?.document).toMatchObject({ statedGross: null, extraction: null });
  });

  it("ignoriert fremde Codes und überspringt mittlere Seiten", async () => {
    const { id } = await documents.uploadDocument(actor, { filename: "fremd.pdf", bytes: qrPdf(link, GIROCODE, "PAY:EUR119.90") });
    expect((await documents.getDocument(id))?.document).toMatchObject({ statedGross: null, extraction: null });
  });

  it("verwirft übergroße und beschädigte Dateien und liest den nächsten Beleg weiter", async () => {
    const { girocodeLesen } = await import("./girocode-lesen.ts");
    expect(await girocodeLesen(new Uint8Array(17 * 1024 * 1024), "pdf")).toBeNull();
    expect(await girocodeLesen(Buffer.from("89504e470d0a1a0a0000000d494844520000004000000040", "hex"), "png")).toBeNull();
    expect(await girocodeLesen(qrPdf(GIROCODE), "pdf")).toEqual(vorschlag);
  });
});
