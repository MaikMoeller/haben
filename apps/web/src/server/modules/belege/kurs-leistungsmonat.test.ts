import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "./test-kontierung.ts";

/*
 * USt-Umrechnungskurs eines Belegs nach dem Monat der Leistung (§ 16 Abs. 6 Satz 1 UStG, #2093). Fall aus dem Issue:
 * sonstige Leistung aus dem Drittland vom 07. bis 19.10.2026, Rechnung vom 05.11.2026 über 1.000,00 USD, § 13b.
 * Kurse: Oktober 1,1202 (BMF), November 1,1500 (erfunden, damit sich die Monate unterscheiden).
 */

// Ausgelesen wird nur im Test der KI-Auslesung, mit festen Werten
const ki = vi.hoisted(() => ({ an: false }));
vi.mock("./extraction.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./extraction.ts")>();
  return { ...original, extractionAvailable: () => ki.an, extractDocument: vi.fn() };
});

const OKTOBER = { currency: "USD", month: "2026-10", rate: "1.1202" };
const NOVEMBER = { currency: "USD", month: "2026-11", rate: "1.15" };
/** 1.000,00 USD / 1,1202 = 892,70 €; die Steuer nach § 13b ist 19 % davon */
const NETTO_OKTOBER = 89_270;
const STEUER_OKTOBER = 16_961;
const HEUTE = "2026-11-20";

describe.skipIf(!testDatabaseUrl)("Belege: Kurs nach dem Monat der Leistung (Postgres)", () => {
  let documents: typeof import("./index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let vat: typeof import("../umsatzsteuer/vat-figures.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./index.ts");
    stammdaten = await import("../stammdaten/index.ts");
    vat = await import("../umsatzsteuer/vat-figures.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function reset(kontenrahmen: "SKR03" | "SKR04" = "SKR03", versteuerung: "ist" | "soll" = "ist") {
    await leeren(sql)`truncate document_cancellations, vat_returns, journal_lines, journal_entries, document_amounts, documents,
      exchange_rates, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', ${versteuerung}, ${kontenrahmen})`;
  }

  const eingabe = (o: { serviceFrom?: string | null; serviceTo?: string | null; reverseCharge?: "drittland" | "ig_erwerb" | null } = {}) => ({
    supplierName: o.reverseCharge === "ig_erwerb" ? "Beispiel Handel GmbH" : "Example Consulting Inc.",
    supplierUstId: o.reverseCharge === "ig_erwerb" ? "ATU12345675" : "",
    invoiceNumber: `EC-${++seq}`,
    documentDate: "2026-11-05",
    dueDate: null,
    serviceFrom: o.serviceFrom === undefined ? "2026-10-07" : o.serviceFrom,
    serviceTo: o.serviceTo === undefined ? "2026-10-19" : o.serviceTo,
    category: o.reverseCharge === "ig_erwerb" ? ("wareneinkauf" as const) : ("fremdleistung" as const),
    payment: "bank" as const,
    note: "",
    reverseCharge: o.reverseCharge === undefined ? ("drittland" as const) : o.reverseCharge,
    currency: "USD",
    exchangeRate: null as string | null,
    amounts: [{ taxRate: 1900 as const, net: 0, tax: 0, originalNet: 100_000, originalTax: 0 }],
  });

  async function beleg(input: ReturnType<typeof eingabe>) {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, seq % 256, Math.floor(seq / 256), 93]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `kurs-${seq}.jpg` });
    await documents.updateDocument(actor, id, mitKontierung(input));
    return id;
  }

  async function hinweise(id: string) {
    const geladen = (await documents.getDocument(id))!;
    return documents.bookingIssues(geladen.document, geladen.amounts, HEUTE, geladen.positionen);
  }

  for (const kontenrahmen of ["SKR03", "SKR04"] as const) {
    for (const versteuerung of ["ist", "soll"] as const) {
      it(`${kontenrahmen}, ${versteuerung}: § 13b Drittland, Leistung im Oktober, Rechnung im November: Kurs 10/2026, Kz 84/85 im November`, async () => {
        await reset(kontenrahmen, versteuerung);
        const id = await beleg(eingabe());
        // Ohne Kurse wartet der Beleg auf den Oktober, nicht auf den November
        expect((await documents.getDocument(id))!.document).toMatchObject({ exchangeRate: null, net: 0 });
        expect(await hinweise(id)).toEqual([
          "Kurs für USD 10/2026 fehlt weiterhin; buchst du jetzt, wartet der Beleg darauf. Ruf die BMF-Kurse ab oder lade die BMF-Datei hoch (Einstellungen › Fremdwährung)",
        ]);

        await stammdaten.storeExchangeRates(actor, [OKTOBER, NOVEMBER], "bmf");
        expect(await documents.applyPublishedRates(actor)).toBe(1);
        expect((await documents.getDocument(id))!.document).toMatchObject({
          exchangeRate: "1.120200",
          exchangeRateSource: "ust",
          exchangeRateDate: "2026-10-01",
          net: NETTO_OKTOBER,
          tax: STEUER_OKTOBER,
          gross: NETTO_OKTOBER,
        });
        expect(await hinweise(id)).toEqual([]);

        // Die Steuer entsteht mit der Rechnung im November (§ 13b Abs. 2 Nr. 1 UStG), umgerechnet mit dem Kurs der Leistung
        await documents.bookDocument(actor, id);
        const november = await vat.computeVatFigures({ year: 2026, month: 11 });
        expect({ kz84: november.kz84, kz85: november.kz85, kz67: november.kz67 }).toEqual({
          kz84: NETTO_OKTOBER,
          kz85: STEUER_OKTOBER,
          kz67: STEUER_OKTOBER,
        });
        const oktober = await vat.computeVatFigures({ year: 2026, month: 10 });
        expect({ kz84: oktober.kz84, kz85: oktober.kz85 }).toEqual({ kz84: 0, kz85: 0 });
      });
    }
  }

  it("Leistung nach dem Belegdatum, ohne Leistungszeitraum und beim innergemeinschaftlichen Erwerb: Kurs des Belegmonats", async () => {
    await reset();
    await stammdaten.storeExchangeRates(actor, [OKTOBER, NOVEMBER], "bmf");
    const vorauszahlung = await beleg(eingabe({ serviceFrom: "2026-11-01", serviceTo: "2027-10-31" }));
    const ohneZeitraum = await beleg(eingabe({ serviceFrom: null, serviceTo: null }));
    const erwerb = await beleg(eingabe({ reverseCharge: "ig_erwerb" }));
    for (const id of [vorauszahlung, ohneZeitraum, erwerb]) {
      expect((await documents.getDocument(id))!.document).toMatchObject({ exchangeRate: "1.150000", exchangeRateDate: "2026-11-01" });
    }
    // Leistung am Belegdatum: dessen Monat
    const amTag = await beleg(eingabe({ serviceFrom: "2026-10-20", serviceTo: "2026-11-05" }));
    expect((await documents.getDocument(amTag))!.document).toMatchObject({ exchangeRateDate: "2026-11-01" });
  });

  it("ungebuchter Beleg mit dem Kurs des Belegmonats von vor dem Update: nicht damit gebucht, wartet und wird ohne Zutun umgestellt", async () => {
    await reset();
    await stammdaten.storeExchangeRates(actor, [NOVEMBER], "bmf");
    // So hat Haben bisher gespeichert: Leistungszeitraum im Oktober, Kurs des Novembers
    const id = await beleg(eingabe({ serviceFrom: null, serviceTo: null }));
    await sql`update documents set service_from = '2026-10-07', service_to = '2026-10-19' where id = ${id}`;
    expect((await documents.getDocument(id))!.document).toMatchObject({ exchangeRate: "1.150000", exchangeRateDate: "2026-11-01" });
    expect(await hinweise(id)).toEqual([
      "Kurs für USD 10/2026 fehlt weiterhin; buchst du jetzt, wartet der Beleg darauf. Ruf die BMF-Kurse ab oder lade die BMF-Datei hoch (Einstellungen › Fremdwährung) (Monat der Leistung; der Kurs am Beleg ist der für 11/2026)",
    ]);
    // Der falsche Kurs des Novembers wird nicht benutzt: Der Beleg wartet auf den Oktober
    await documents.bookDocument(actor, id);
    expect((await documents.getDocument(id))!.document).toMatchObject({ status: "wartend", lockedAt: null });

    // Ein manuell eingetragener Kurs rechnet um; erst der BMF-Kurs löst die Buchung aus
    await stammdaten.storeExchangeRates(actor, [OKTOBER], "manuell");
    expect(await documents.applyPublishedRates(actor)).toBe(1);
    expect((await documents.getDocument(id))!.document).toMatchObject({
      exchangeRate: "1.120200",
      exchangeRateDate: "2026-10-01",
      net: NETTO_OKTOBER,
      status: "wartend",
    });
    await stammdaten.storeExchangeRates(actor, [OKTOBER], "bmf");
    expect(await documents.applyPublishedRates(actor)).toBe(1);
    expect((await documents.getDocument(id))!.document.status).toBe("gebucht");
    expect(await documents.applyPublishedRates(actor)).toBe(0);
  });

  it("Formular von vor dem Umstellen gespeichert: ohne Kurs bleibt der neue USt-Kurs, mit altem Kurs würde er eigener (#2138)", async () => {
    await reset();
    await stammdaten.storeExchangeRates(actor, [NOVEMBER], "bmf");
    const id = await beleg(eingabe({ serviceFrom: null, serviceTo: null }));
    await sql`update documents set service_from = '2026-10-07', service_to = '2026-10-19' where id = ${id}`;
    await stammdaten.storeExchangeRates(actor, [OKTOBER], "bmf");
    expect(await documents.applyPublishedRates(actor)).toBe(1);
    // Das Formular stand noch mit „1,15“ offen; es schickt den unveränderten übernommenen Kurs nicht mit (kursFuerSpeichern)
    await documents.updateDocument(actor, id, mitKontierung({ ...eingabe(), exchangeRate: null }));
    expect((await documents.getDocument(id))!.document).toMatchObject({ exchangeRate: "1.120200", exchangeRateSource: "ust", net: NETTO_OKTOBER });
    // Ein Kurs im Feld zählt dagegen als eigener Kurs: deshalb darf das Formular den alten nicht schicken
    await documents.updateDocument(actor, id, mitKontierung({ ...eingabe(), exchangeRate: "1,15" }));
    expect((await documents.getDocument(id))!.document).toMatchObject({ exchangeRate: "1.150000", exchangeRateSource: "manuell" });
  });

  it("alter Stand mit gleichem Kurs in Beleg- und Leistungsmonat: ohne Zutun auf den Leistungsmonat umgestellt und buchbar", async () => {
    await reset();
    const gleich = { ...NOVEMBER, rate: OKTOBER.rate };
    await stammdaten.storeExchangeRates(actor, [gleich], "bmf");
    // Gespeichert wie vor dem Update: Leistung im Oktober, Kurs des Novembers, der zufällig dem Oktober gleicht
    const id = await beleg(eingabe({ serviceFrom: null, serviceTo: null }));
    await sql`update documents set service_from = '2026-10-07', service_to = '2026-10-19' where id = ${id}`;
    expect((await documents.getDocument(id))!.document).toMatchObject({ exchangeRate: "1.120200", exchangeRateDate: "2026-11-01" });

    await stammdaten.storeExchangeRates(actor, [OKTOBER], "bmf");
    expect(await documents.applyPublishedRates(actor)).toBe(1);
    expect((await documents.getDocument(id))!.document).toMatchObject({ exchangeRate: "1.120200", exchangeRateDate: "2026-10-01", net: NETTO_OKTOBER });
    expect(await hinweise(id)).toEqual([]);
    expect(await documents.applyPublishedRates(actor)).toBe(0);
  });

  it("Neu erfassen nach dem Storno behält Leistungszeitraum und Kurs des Leistungsmonats", async () => {
    await reset();
    await stammdaten.storeExchangeRates(actor, [OKTOBER, NOVEMBER], "bmf");
    const id = await beleg(eingabe());
    await documents.bookDocument(actor, id);
    const cancellation = await import("./cancellation.ts");
    await cancellation.cancelDocument(actor, id, {}, HEUTE);
    const neu = await cancellation.reenterDocument(actor, id);
    expect((await documents.getDocument(neu))!.document).toMatchObject({
      serviceFrom: "2026-10-07",
      serviceTo: "2026-10-19",
      exchangeRate: "1.120200",
      exchangeRateDate: "2026-10-01",
      net: NETTO_OKTOBER,
    });
    expect(await hinweise(neu)).toEqual([]);
    expect(await documents.applyPublishedRates(actor)).toBe(0);
  });

  it("Erwerb mit später Rechnung: Kurs des Monats, in dem die Erwerbsteuer entsteht (#2139)", async () => {
    await reset();
    await stammdaten.storeExchangeRates(actor, [OKTOBER, NOVEMBER, { currency: "USD", month: "2027-01", rate: "1.2" }], "bmf");
    // Lieferung im Oktober, Rechnung erst im Januar: Die Steuer entsteht mit Ablauf des Novembers (§ 13 Abs. 1 Nr. 6 UStG)
    const id = await beleg({ ...eingabe({ reverseCharge: "ig_erwerb" }), documentDate: "2027-01-10" });
    expect((await documents.getDocument(id))!.document).toMatchObject({ exchangeRate: "1.150000", exchangeRateDate: "2026-11-01" });
  });

  it("KI-Auslesung mit Leistungszeitraum: Kurs des Leistungsmonats", async () => {
    await reset();
    await stammdaten.storeExchangeRates(actor, [OKTOBER, NOVEMBER], "bmf");
    const extraction = await import("./extraction.ts");
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({
      extraction: { quelle: "test" } as unknown as import("./extraction.ts").Extraction,
      fields: {
        supplierName: "Example Consulting Inc.",
        supplierUstId: "",
        invoiceNumber: "EC-KI",
        documentDate: "2026-11-05",
        dueDate: null,
        serviceFrom: "2026-10-07",
        serviceTo: "2026-10-19",
        currency: "USD",
        category: "fremdleistung",
        reverseCharge: "drittland",
        amounts: [{ taxRate: 0, net: 100_000, tax: 0 }],
        warnings: ["Währung USD: bitte den Umrechnungskurs eintragen"],
      },
    });
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 7, 7, 93]);
    ki.an = true;
    const { id } = await documents.uploadDocument(actor, { bytes, filename: "ki.jpg" }).finally(() => {
      ki.an = false;
    });
    expect((await documents.getDocument(id))!.document).toMatchObject({
      exchangeRate: "1.120200",
      exchangeRateDate: "2026-10-01",
      net: NETTO_OKTOBER,
      tax: STEUER_OKTOBER,
      extractionError: null,
    });
  });

  it("KI-Auslesung eines innergemeinschaftlichen Erwerbs mit Leistungszeitraum: Kurs des Belegmonats", async () => {
    await reset();
    await stammdaten.storeExchangeRates(actor, [OKTOBER, NOVEMBER], "bmf");
    const extraction = await import("./extraction.ts");
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({
      extraction: { quelle: "test" } as unknown as import("./extraction.ts").Extraction,
      fields: {
        supplierName: "Beispiel Handel GmbH",
        supplierUstId: "ATU12345675",
        invoiceNumber: "BH-KI",
        documentDate: "2026-11-05",
        dueDate: null,
        serviceFrom: "2026-10-07",
        serviceTo: "2026-10-19",
        currency: "USD",
        category: "wareneinkauf",
        reverseCharge: "ig_erwerb",
        amounts: [{ taxRate: 1900, net: 100_000, tax: 0 }],
        warnings: [],
      },
    });
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 8, 8, 93]);
    ki.an = true;
    const { id } = await documents.uploadDocument(actor, { bytes, filename: "ki-erwerb.jpg" }).finally(() => {
      ki.an = false;
    });
    expect((await documents.getDocument(id))!.document).toMatchObject({ reverseCharge: "ig_erwerb", exchangeRate: "1.150000", exchangeRateDate: "2026-11-01" });
  });

  it("Tageskurs ohne Kursdatum: Datum der Leistung wie beim USt-Kurs", async () => {
    await reset();
    await sql`update company set tageskurs = true`;
    const id = await beleg({ ...eingabe(), exchangeRate: "1,12" });
    expect((await documents.getDocument(id))!.document).toMatchObject({ exchangeRateSource: "tageskurs", exchangeRateDate: "2026-10-19" });
  });
});
