import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * „Als Vorlage anlegen“ (#3298): Ein Beleg mit dem Hinweis „angekündigter Abschlag“ oder „Laut KI kein Beleg“ belegt das
 * Dauerbeleg-Formular vor — Lieferant, Beträge je Steuersatz, Kategorie und Beschreibung aus der Auslesung, die Datei aus
 * dem Speicher über ihren SHA-256. Nach dem Speichern besteht die Vorlage mit derselben Datei, und der Beleg ist abgeleitet
 * „In Vorlage übernommen“.
 */
describe.skipIf(!testDatabaseUrl)("Vorlage aus einem Beleg (Postgres, #3298)", () => {
  let sql: postgres.Sql;
  let vorlageAusBeleg: typeof import("./vorlage-aus-beleg.ts");
  let vorlagegrundlage: typeof import("./vorlagegrundlage.ts");
  let storage: typeof import("../../storage.ts");
  const actor = "test-user";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    vorlageAusBeleg = await import("./vorlage-aus-beleg.ts");
    vorlagegrundlage = await import("./vorlagegrundlage.ts");
    storage = await import("../../storage.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate document_cancellations, document_splits, document_amounts, documents, recurring_documents, exchange_rates, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, rechtsform)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'ist', 'SKR03', 'gmbh')`;
  });

  /** Auslesung eines Abschlagsplans: Hinweis „angekündigter Abschlag“, Beträge und Belegzeilen je Steuersatz */
  const AUSLESUNG = {
    rechnungsnummer: "R-4711",
    vertragsnummer: ["NW-0815"],
    kuenftigeForderung: false,
    abschlagszahlung: true,
    keinBeleg: false,
    kategorie: "sonstiges",
    betraege: [
      { steuersatz: "19", netto: "121.00", steuer: "22.99", vorzeichen: "plus" },
      { steuersatz: "7", netto: "50.00", steuer: "3.50", vorzeichen: "plus" },
    ],
    positionen: [
      { beschreibung: "Abschlag Strom", steuersatz: "19", netto: "121.00" },
      { beschreibung: "Abschlag Nahwärme", steuersatz: "7", netto: "50.00" },
    ],
  };

  async function vorlageAnlegen(sha256: string, name = "Vorlage") {
    const [row] = await sql<{ id: string }[]>`
      insert into recurring_documents (name, supplier_name, amounts, recurrence, anchor_day, start_date, next_date, sha256, filename, mime_type, size)
      values (${name}, 'Nordlicht Energie', '[]'::jsonb, 'P1M', 1, date '2026-01-01', date '2026-02-01', ${sha256}, 'abschlagsplan.pdf', 'application/pdf', 100)
      returning id`;
    return row!.id;
  }

  interface BelegOptionen {
    extraction?: Record<string, unknown> | null;
    status?: "neu" | "gebucht" | "wartend";
    abgelegt?: boolean;
    recurringDocumentId?: string | null;
    supplierName?: string;
    supplierUstId?: string;
    currency?: string;
    net?: number;
    tax?: number;
  }

  /** Beleg mit gespeicherter Datei; ohne eigene Datei ein kleines PDF mit laufender Nummer */
  async function beleg(opts: BelegOptionen = {}) {
    const bytes = new TextEncoder().encode(`%PDF-1.4\n% Beleg ${++seq}\n%%EOF\n`);
    const sha256 = await storage.storeFile(bytes);
    const id = crypto.randomUUID();
    const abgelegtAm = opts.abgelegt ? new Date("2026-12-16T10:00:00Z") : null;
    const extraction = opts.extraction === undefined ? AUSLESUNG : opts.extraction;
    await sql`
      insert into documents (id, sha256, filename, mime_type, size, status, extracted_by, extraction_status, extraction, recurring_document_id,
        recurring_period, abgelegt_am, abgelegt_grund, supplier_name, supplier_ust_id, currency, invoice_number, document_date, gross, net, tax, payment)
      values (${id}, ${sha256}, 'abschlagsplan.pdf', 'application/pdf', ${bytes.byteLength}, ${opts.status ?? "neu"}::document_status, 'ki',
        'fertig'::extraction_status, ${extraction === null ? null : JSON.stringify(extraction)}::jsonb, ${opts.recurringDocumentId ?? null},
        ${opts.recurringDocumentId ? "2026-03-01" : null}, ${abgelegtAm ? abgelegtAm.toISOString() : null}::timestamptz,
        ${abgelegtAm ? "kein_buchungsbeleg" : null}, ${opts.supplierName ?? "Nordlicht Energie"}, ${opts.supplierUstId ?? "DE 111 222 333"},
        ${opts.currency ?? "EUR"}, 'R-4711', '2026-03-01', ${(opts.net ?? 17100) + (opts.tax ?? 2649)}, ${opts.net ?? 17100}, ${opts.tax ?? 2649}, 'bank')`;
    return { id, sha256, bytes };
  }

  it("belegt Lieferant, Beträge je Satz, Kategorie und Beschreibung aus der Auslesung vor", async () => {
    const b = await beleg();
    const ergebnis = await vorlageAusBeleg.vorlageAusBeleg(b.id, "2026-12-16");
    expect(ergebnis).not.toBeNull();
    expect(ergebnis!.belegId).toBe(b.id);
    expect(ergebnis!.datei).toEqual({ href: `/api/beleg/${b.id}?download`, name: "abschlagsplan.pdf", groesse: `${b.bytes.byteLength} B` });
    expect(ergebnis!.initial).toEqual({
      name: "Abschlag Nordlicht Energie",
      supplierName: "Nordlicht Energie",
      supplierUstId: "DE 111 222 333",
      supplierContactId: null,
      reference: "",
      payment: "bank",
      amounts: [
        { taxRate: 1900, net: 12100, tax: 2299, category: "sonstiges", description: "Abschlag Strom" },
        { taxRate: 700, net: 5000, tax: 350, category: "sonstiges", description: "Abschlag Nahwärme" },
      ],
      taxShown: true,
      kleinbetrag: false,
      note: "",
      recurrence: "P1M",
      nextDate: "2027-01-01",
      anchorDay: 1,
      startDate: "2027-01-01",
      endDate: null,
      dueDays: 0,
    });
  });

  it("nimmt die Kategorie nur, wenn sie sich als Dauerbeleg erfassen lässt, und liest die Auslesung statt der Splits", () => {
    const werte = vorlageAusBeleg.vorlageWerteAusBeleg(
      { supplierName: "Nordlicht Energie", supplierUstId: "", supplierContactId: null, payment: "privat", currency: "EUR", net: 0, tax: 0 },
      { kategorie: "anlage", betraege: [{ steuersatz: "19", netto: "10.00", steuer: "1.90" }] },
      "2026-12-16",
    );
    expect(werte.amounts).toEqual([{ taxRate: 1900, net: 1000, tax: 190, category: "", description: "" }]);
    expect(werte.payment).toBe("privat");
    expect(werte.taxShown).toBe(true);
    expect(werte.name).toBe("Abschlag Nordlicht Energie");
  });

  it("nimmt ohne Beträge in der Auslesung die des Belegs, ohne beides eine leere Zeile", () => {
    const ohneAuslesung = vorlageAusBeleg.vorlageWerteAusBeleg(
      { supplierName: "", supplierUstId: "", supplierContactId: null, payment: "bank", currency: "EUR", net: 10000, tax: 1900 },
      { kategorie: "miete" },
      "2026-12-16",
    );
    expect(ohneAuslesung.amounts).toEqual([{ taxRate: 1900, net: 10000, tax: 1900, category: "miete", description: "" }]);
    expect(ohneAuslesung.name).toBe("Abschlag");
    const leer = vorlageAusBeleg.vorlageWerteAusBeleg(
      { supplierName: "Nordlicht", supplierUstId: "", supplierContactId: null, payment: "bank", currency: "EUR", net: 0, tax: 0 },
      null,
      "2026-12-16",
    );
    expect(leer.amounts).toEqual([{ taxRate: 0, net: 0, tax: 0, category: "", description: "" }]);
    expect(leer.taxShown).toBe(false);
  });

  it("zieht Zeilen mit vorzeichen: minus ab und übernimmt keine negativen Beträge", () => {
    const doc = { supplierName: "Nordlicht", supplierUstId: "", supplierContactId: null, payment: "bank" as const, currency: "EUR", net: 0, tax: 0 };
    // 200 plus und 100 minus im selben Satz ergeben 100 netto
    const gemischt = vorlageAusBeleg.vorlageWerteAusBeleg(
      doc,
      {
        betraege: [
          { steuersatz: "19", netto: "200.00", steuer: "38.00", vorzeichen: "plus" },
          { steuersatz: "19", netto: "100.00", steuer: "19.00", vorzeichen: "minus" },
        ],
      },
      "2026-12-16",
    );
    expect(gemischt.amounts).toEqual([{ taxRate: 1900, net: 10000, tax: 1900, category: "", description: "" }]);
    // nur minus bleibt negativ und wird nicht ins Formular übernommen
    const nurMinus = vorlageAusBeleg.vorlageWerteAusBeleg(
      doc,
      {
        betraege: [{ steuersatz: "19", netto: "100.00", steuer: "19.00", vorzeichen: "minus" }],
      },
      "2026-12-16",
    );
    expect(nurMinus.amounts).toEqual([{ taxRate: 0, net: 0, tax: 0, category: "", description: "" }]);
    // gedrucktes Minus ohne vorzeichen ergibt ebenfalls keine negative Zeile
    const gedrucktMinus = vorlageAusBeleg.vorlageWerteAusBeleg(
      doc,
      {
        betraege: [{ steuersatz: "19", netto: "-100.00", steuer: "-19.00" }],
      },
      "2026-12-16",
    );
    expect(gedrucktMinus.amounts).toEqual([{ taxRate: 0, net: 0, tax: 0, category: "", description: "" }]);
    // negativer Beleg (Gutschrift) ergibt keine Ausgabenvorlage
    const negativerBeleg = vorlageAusBeleg.vorlageWerteAusBeleg({ ...doc, net: -10000, tax: -1900 }, null, "2026-12-16");
    expect(negativerBeleg.amounts).toEqual([{ taxRate: 0, net: 0, tax: 0, category: "", description: "" }]);
  });

  it("übernimmt bei Fremdwährung die Euro-Werte des Belegs, nicht die Beträge der Auslesung", () => {
    const usd = { supplierName: "Nordlicht", supplierUstId: "", supplierContactId: null, payment: "bank" as const, currency: "USD", net: 10000, tax: 1900 };
    const werte = vorlageAusBeleg.vorlageWerteAusBeleg(usd, { ...AUSLESUNG }, "2026-12-16");
    expect(werte.amounts).toEqual([{ taxRate: 1900, net: 10000, tax: 1900, category: "sonstiges", description: "Abschlag Strom" }]);
    // ohne umgerechnete Euro-Werte bleibt die Zeile leer, statt Fremdwährungsbeträge 1:1 als Euro zu zeigen
    const ohneEuro = vorlageAusBeleg.vorlageWerteAusBeleg({ ...usd, net: 0, tax: 0 }, { ...AUSLESUNG }, "2026-12-16");
    expect(ohneEuro.amounts).toEqual([{ taxRate: 0, net: 0, tax: 0, category: "sonstiges", description: "" }]);
  });

  it("gibt bei ungültiger oder unbekannter id null zurück", async () => {
    expect(await vorlageAusBeleg.vorlageAusBeleg("keine-uuid", "2026-12-16")).toBeNull();
    expect(await vorlageAusBeleg.vorlageAusBeleg("123456", "2026-12-16")).toBeNull();
    expect(await vorlageAusBeleg.vorlageAusBeleg(crypto.randomUUID(), "2026-12-16")).toBeNull();
  });

  it("bietet keine Vorlage an, wenn der Hinweis fehlt", async () => {
    const b = await beleg({ extraction: { ...AUSLESUNG, abschlagszahlung: false, kuenftigeForderung: false } });
    expect(await vorlageAusBeleg.vorlageAusBeleg(b.id, "2026-12-16")).toBeNull();
    await expect(vorlageAusBeleg.dateiAusBeleg(b.id)).rejects.toThrow("Aus diesem Beleg lässt sich keine Vorlage anlegen.");
  });

  it("bietet die Vorlage auch bei „Laut KI kein Beleg“ an (Vertrag, Mietvertrag)", async () => {
    const b = await beleg({
      extraction: { ...AUSLESUNG, abschlagszahlung: false, kuenftigeForderung: false, keinBeleg: true, kategorie: "miete" },
    });
    expect((await vorlagegrundlage.vorlageHinweiseLautKi(b.id)).angekuendigterAbschlag).toBe(false);
    const ergebnis = await vorlageAusBeleg.vorlageAusBeleg(b.id, "2026-12-16");
    expect(ergebnis).not.toBeNull();
    expect(ergebnis!.belegId).toBe(b.id);
    expect(ergebnis!.initial.amounts[0]).toMatchObject({ taxRate: 1900, net: 12100, tax: 2299 });
    expect(ergebnis!.initial.name).toBe("Abschlag Nordlicht Energie");
    expect(await vorlageAusBeleg.dateiAusBeleg(b.id)).toMatchObject({ filename: "abschlagsplan.pdf" });
  });

  it("übernimmt bei Fremdwährung die Euro-Beträge des Belegs aus der Datenbank", async () => {
    const b = await beleg({ currency: "USD", net: 10000, tax: 1900 });
    const ergebnis = await vorlageAusBeleg.vorlageAusBeleg(b.id, "2026-12-16");
    expect(ergebnis!.initial.amounts).toEqual([{ taxRate: 1900, net: 10000, tax: 1900, category: "sonstiges", description: "Abschlag Strom" }]);
  });

  it("bietet keine Vorlage an, wenn ein Dauerbeleg mit derselben Datei besteht", async () => {
    const b = await beleg();
    await vorlageAnlegen(b.sha256);
    expect(await vorlageAusBeleg.vorlageAusBeleg(b.id, "2026-12-16")).toBeNull();
    expect((await vorlagegrundlage.vorlageHinweiseLautKi(b.id)).inVorlage).toBe(true);
  });

  it("bietet keine Vorlage an für abgelegte, gebuchte und Termin-Belege", async () => {
    const vorlageId = await vorlageAnlegen("f".repeat(64));
    const abgelegt = await beleg({ abgelegt: true });
    const gebucht = await beleg({ status: "gebucht" });
    const termin = await beleg({ recurringDocumentId: vorlageId });
    for (const b of [abgelegt, gebucht, termin]) {
      expect(await vorlageAusBeleg.vorlageAusBeleg(b.id, "2026-12-16")).toBeNull();
      await expect(vorlageAusBeleg.dateiAusBeleg(b.id)).rejects.toThrow("Aus diesem Beleg lässt sich keine Vorlage anlegen.");
    }
    // Der Hinweis fehlt bei diesen Belegen nicht: abgelegt, gebucht und ein Termin-Beleg sind trotzdem kein offenes Original
    expect((await vorlagegrundlage.vorlageHinweiseLautKi(abgelegt.id)).angekuendigterAbschlag).toBe(true);
  });

  it("shaAusBeleg liefert die Datei-Kennung für den Sichtcheck und null für Unbekanntes", async () => {
    const b = await beleg();
    expect(await vorlageAusBeleg.shaAusBeleg(b.id)).toBe(b.sha256);
    expect(await vorlageAusBeleg.shaAusBeleg("keine-uuid")).toBeNull();
    expect(await vorlageAusBeleg.shaAusBeleg(crypto.randomUUID())).toBeNull();
  });

  it("legt die Vorlage mit der Datei des Belegs an; der Beleg ist danach „In Vorlage übernommen“", async () => {
    const dauerbelege = await import("./dauerbelege.ts");
    const b = await beleg();
    const ergebnis = await vorlageAusBeleg.vorlageAusBeleg(b.id, "2026-12-16");
    // wie saveDauerbeleg die Vorlage aus dem FormData liest
    const eingabe = dauerbelege.dauerbelegInputSchema.parse(JSON.parse(JSON.stringify(ergebnis!.initial)));
    const angelegt = await vorlageAusBeleg.createDauerbelegAusBeleg(actor, b.id, eingabe);
    const [row] = await sql<{ sha256: string; filename: string; amounts: unknown }[]>`
      select sha256, filename, amounts from recurring_documents where id = ${angelegt.id}`;
    expect(row!.sha256).toBe(b.sha256);
    expect(row!.filename).toBe("abschlagsplan.pdf");
    expect(row!.amounts).toMatchObject([
      { taxRate: 1900, net: 12100, tax: 2299, category: "sonstiges", description: "Abschlag Strom" },
      { taxRate: 700, net: 5000, tax: 350, category: "sonstiges", description: "Abschlag Nahwärme" },
    ]);
    // dieselbe Datei im Speicher, kein zweiter Upload
    expect(await sql`select count(*)::int as anzahl from documents where sha256 = ${b.sha256}`).toEqual([{ anzahl: 1 }]);
    expect(Buffer.from(await storage.loadFile(b.sha256))).toEqual(Buffer.from(b.bytes));
    // der Beleg bleibt gespeichert `neu` und ist abgeleitet „In Vorlage übernommen“
    const [doc] = await sql<{ status: string }[]>`select status from documents where id = ${b.id}`;
    expect(doc!.status).toBe("neu");
    expect(await vorlagegrundlage.inVorlageLautKi(b.id)).toBe(true);
    expect(await vorlagegrundlage.vorlageHinweiseLautKi(b.id)).toEqual({ inVorlage: true, angekuendigterAbschlag: true, keinBeleg: false });
    expect(vorlagegrundlage.zustandVon({ status: "neu", abgelegtAm: null }, true)).toBe("in_vorlage");
    // ein zweites Mal geht nicht: Der Beleg hängt jetzt an einer Vorlage
    await expect(vorlageAusBeleg.dateiAusBeleg(b.id)).rejects.toThrow("Aus diesem Beleg lässt sich keine Vorlage anlegen.");
  });
});
