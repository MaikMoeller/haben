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
      laufzeit: { minTermEnd: null, renewalMonths: null, noticePeriod: null },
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

  describe("Steuersatz, den ein Dauerbeleg nicht kennt (#2805)", () => {
    const doc = { supplierName: "Nordlicht", supplierUstId: "", supplierContactId: null, payment: "bank" as const, currency: "EUR", net: 12000, tax: 2400 };
    const LEER = [{ taxRate: 0, net: 0, tax: 0, category: "", description: "" }];
    const amounts = (extraction: Record<string, unknown> | null, beleg = doc) => vorlageAusBeleg.vorlageWerteAusBeleg(beleg, extraction, "2026-12-16").amounts;
    const zeile = (steuersatz: string, netto: string, steuer: string) => ({ steuersatz, netto, steuer, vorzeichen: "plus" });

    it.each([
      ["20", "24.00"],
      ["7.8", "9.36"],
      ["", "24.00"],
      ["27", "32.40"],
    ])("lässt die Beträge bei „%s“ leer, statt 19 oder 0 % zu setzen", (satz, steuer) => {
      expect(amounts({ betraege: [zeile(satz, "120.00", steuer)] })).toEqual(LEER);
    });

    it("lässt sie auch leer, wenn daneben 19 % stehen: Sonst fehlte ein Teil des Betrags", () => {
      expect(amounts({ betraege: [zeile("19", "100.00", "19.00"), zeile("20", "20.00", "4.00")] }, { ...doc, tax: 2300 })).toEqual(LEER);
    });

    it("ohne Beträge in der Auslesung und in Fremdwährung zählt der Satz nur, wenn er zu Netto und Steuer passt", () => {
      expect(amounts(null)).toEqual(LEER);
      expect(amounts({ betraege: [zeile("8.1", "120.00", "9.72")] }, { ...doc, currency: "CHF", net: 12800, tax: 1037 })).toEqual(LEER);
      expect(amounts(null, { ...doc, tax: 840 })).toEqual([{ taxRate: 700, net: 12000, tax: 840, category: "", description: "" }]);
      // Bei kleinen Beträgen liegt das Verhältnis durch die Rundung daneben: 0,30 € zu 19 % sind 0,06 € Steuer
      expect(amounts(null, { ...doc, net: 30, tax: 6 })).toEqual([{ taxRate: 1900, net: 30, tax: 6, category: "", description: "" }]);
    });

    it("lässt sie in Fremdwährung leer, wenn ein Satz fehlt oder 19 und 7 % gemischt sind, und ohne Netto auch", () => {
      const usd = { ...doc, currency: "USD", net: 20_000 };
      expect(amounts({ betraege: [zeile("", "220.00", "0.00")] }, { ...usd, tax: 0 })).toEqual(LEER);
      // 100,00 € zu 19 % und 100,00 € zu 7 %: 26,00 € Steuer auf 200,00 € passen zu keinem Satz
      expect(amounts({ betraege: [zeile("19", "110.00", "20.90"), zeile("7", "110.00", "7.70")] }, { ...usd, tax: 2600 })).toEqual(LEER);
      expect(amounts(null, { ...doc, net: 0, tax: 1900 })).toEqual(LEER);
    });

    const werte = (extraction: Record<string, unknown> | null, beleg = doc) => vorlageAusBeleg.vorlageWerteAusBeleg(beleg, extraction, "2026-12-16");
    const hinweis = (extraction: Record<string, unknown> | null, beleg = doc) => vorlageAusBeleg.vorlageHinweis(beleg, extraction);
    const LEER_WEIL =
      "Deshalb sind die Beträge leer, trag Satz und Beträge selbst ein. Bei ausländischer Umsatzsteuer: „Nicht ausgewiesen“ und der Bruttobetrag.";

    it("weist der Beleg Steuer aus, steht nicht „Nicht ausgewiesen“ da, und der Hinweis nennt den Grund", () => {
      const zwanzig = { betraege: [zeile("20", "120.00", "24.00")] };
      expect(werte(zwanzig).taxShown).toBe(true);
      expect(hinweis(zwanzig)).toBe(`Dauerbelege kennen nur 19, 7 und 0 %, der Beleg weist 20\u00a0% aus. ${LEER_WEIL}`);
      const gemischt = { betraege: [zeile("19", "100.00", "19.00"), zeile("7.8", "20.00", "1.56"), zeile("20", "20.00", "4.00")] };
      expect(hinweis(gemischt)).toContain("der Beleg weist 7,8\u00a0% und 20\u00a0% aus");
      // Unleserlich oder über 25 %: Beträge hat der Beleg dann keine, die Steuer steht nur in der Auslesung
      const ohneBetraege = { ...doc, net: 0, tax: 0 };
      for (const satz of ["", "27"]) {
        expect(werte({ betraege: [zeile(satz, "120.00", "22.80")] }, ohneBetraege).taxShown).toBe(true);
        expect(hinweis({ betraege: [zeile(satz, "120.00", "22.80")] }, ohneBetraege)).toBe(
          `Ein Steuersatz des Belegs ist nicht lesbar oder liegt über 25 %. ${LEER_WEIL}`,
        );
      }
      expect(hinweis(null)).toBe(`Netto und Steuer des Belegs passen weder zu 19 noch zu 7 %. ${LEER_WEIL}`);
    });

    it("ist neben dem Satz auch die Steuer unleserlich, gilt sie als ausgewiesen: Sonst entstünde still eine Vorlage ohne Vorsteuer", () => {
      const ohneBetraege = { ...doc, net: 0, tax: 0 };
      for (const steuer of ["x", ""]) expect(werte({ betraege: [zeile("", "120.00", steuer)] }, ohneBetraege).taxShown).toBe(true);
      // Eine Zeile zu 0 % weist keine aus, auch ohne lesbare Steuer daneben
      expect(werte({ betraege: [zeile("0", "120.00", ""), zeile("", "10.00", "0.00")] }, ohneBetraege).taxShown).toBe(false);
    });

    it("weist er keine Steuer aus, bleibt „Nicht ausgewiesen“", () => {
      expect(werte({ betraege: [zeile("", "120.00", "0.00")] }, { ...doc, net: 0, tax: 0 }).taxShown).toBe(false);
    });

    it("ohne Hinweis, wenn die Beträge übernommen sind oder der Beleg keine hat", () => {
      expect(hinweis({ betraege: [zeile("19", "100.00", "19.00")] }, { ...doc, net: 10_000, tax: 1900 })).toBeNull();
      expect(hinweis(null, { ...doc, net: 0, tax: 0 })).toBeNull();
      expect(hinweis(null, { ...doc, net: -10_000, tax: -1900 })).toBeNull();
      expect(hinweis(null, { ...doc, currency: "USD", net: 10_000, tax: 700 })).toBeNull();
    });

    it("die Seite bekommt den Hinweis mit der Vorbelegung", async () => {
      const b = await beleg({ extraction: { ...AUSLESUNG, betraege: [zeile("20", "120.00", "24.00")] }, net: 12_000, tax: 2400 });
      const ergebnis = await vorlageAusBeleg.vorlageAusBeleg(b.id, "2026-12-16");
      expect(ergebnis!.hinweis).toContain("der Beleg weist 20\u00a0% aus");
      expect((await vorlageAusBeleg.vorlageAusBeleg((await beleg()).id, "2026-12-16"))!.hinweis).toBeNull();
    });

    it("liest „19 %“ und „19,0“ weiter als 19 %", () => {
      for (const satz of ["19 %", "19,0", "19.00"])
        expect(amounts({ betraege: [zeile(satz, "10.00", "1.90")] })[0]).toMatchObject({ taxRate: 1900, net: 1000 });
    });
  });

  it("gibt bei ungültiger oder unbekannter id null zurück", async () => {
    expect(await vorlageAusBeleg.vorlageAusBeleg("keine-uuid", "2026-12-16")).toBeNull();
    expect(await vorlageAusBeleg.vorlageAusBeleg("123456", "2026-12-16")).toBeNull();
    expect(await vorlageAusBeleg.vorlageAusBeleg(crypto.randomUUID(), "2026-12-16")).toBeNull();
  });

  it("behandelt den Beleg ohne Hinweis als gewöhnliche Rechnung (#4479)", async () => {
    const mitHinweis = await beleg();
    expect((await vorlageAusBeleg.vorlageAusBeleg(mitHinweis.id, "2026-12-16"))?.art).toBe("vorlagegrundlage");
    const ohne = await beleg({ extraction: { ...AUSLESUNG, abschlagszahlung: false, kuenftigeForderung: false } });
    expect((await vorlageAusBeleg.vorlageAusBeleg(ohne.id, "2026-12-16"))?.art).toBe("rechnung");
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
    expect(await vorlagegrundlage.vorlageHinweiseLautKi(b.id)).toEqual({
      inVorlage: true,
      angekuendigterAbschlag: true,
      keinBeleg: false,
      keineRechnung: true,
    });
    expect(vorlagegrundlage.zustandVon({ status: "neu", abgelegtAm: null }, true)).toBe("in_vorlage");
    // ein zweites Mal geht nicht: Der Beleg hängt jetzt an einer Vorlage
    await expect(vorlageAusBeleg.dateiAusBeleg(b.id)).rejects.toThrow("Aus diesem Beleg lässt sich keine Vorlage anlegen.");
  });
});
