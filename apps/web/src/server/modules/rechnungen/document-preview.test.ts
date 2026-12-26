import { computeInvoice } from "@haben/core";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Vorschau aus dem Formular (Postgres)", () => {
  let preview: typeof import("./document-preview.ts");
  let sql: Awaited<ReturnType<typeof setupTestDb>>;

  beforeAll(async () => {
    sql = await setupTestDb();
    preview = await import("./document-preview.ts");
  });

  afterAll(async () => {
    await sql?.end();
  });

  const input = (overrides: Partial<import("./document-preview.ts").DocumentPreviewInput> = {}) =>
    preview.documentPreviewSchema.parse({
      kind: "rechnung",
      number: "2026-001",
      issueDate: "2026-11-02",
      dueDate: "2026-11-16",
      validUntil: null,
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      contactId: null,
      buyerOrderReference: "",
      sellerOrderReference: "",
      despatchAdviceReference: "",
      lines: [{ description: "Beratung", itemNumber: "B-1", quantity: 2000, unit: "Std.", unitPrice: 10000, taxRate: 1900 }],
      discount: null,
      plan: [],
      intro: "Vielen *Dank*",
      note: "",
      taxTreatment: "regulaer",
      exemptionReason: "",
      priceMode: "netto",
      language: "de",
      variant: null,
      corrects: null,
      currency: "EUR",
      skonto: [],
      sepaMandateId: null,
      design: {},
      ...overrides,
    });

  /** Ohne Glyphen und data-tid: Der warme Render-Prozess führt Glyphen mit, die Kennungen vergibt Typst nicht stabil */
  const gesetzt = (svg: string) => svg.replace(/<defs class="glyph">[\s\S]*?<\/defs>/, "").replace(/ data-tid="[^"]*"/g, "");
  const text = (parts: { lines: string[] }[]) => parts.flatMap((part) => part.lines).join("\n");

  it("setzt ein ungespeichertes Formular als Blatt, ohne Kunden mit Hinweis", async () => {
    const result = await preview.documentPreview(input());
    expect(result.svg.startsWith("<svg")).toBe(true);
    expect(result.pages).toBe(1);
    expect(text(result.text)).toContain("[Kunde wählen]");
    expect(text(result.text)).toContain("Vielen Dank");
    expect(text(result.text)).toContain("B-1 Beratung");
  });

  it("zeigt PDF-Briefpapier auch in der Vorschau einer neuen Rechnung", async () => {
    const { renderInvoicePdf } = await import("@haben/dokumente");
    const { sampleDocument } = await import("../../../../../../packages/dokumente/src/samples.ts");
    const { removeBackground, saveBackground } = await import("../stammdaten/background.ts");
    await removeBackground("test-user");
    const ohneBriefpapier = await preview.documentPreview(input());
    try {
      await saveBackground("test-user", renderInvoicePdf(sampleDocument()));
      const mitBriefpapier = await preview.documentPreview(input());
      expect(mitBriefpapier.svg).not.toBe(ohneBriefpapier.svg);
      expect(mitBriefpapier.svg).toContain("data:image/png;base64,");
    } finally {
      await removeBackground("test-user");
    }
  });

  it("zeigt das PDF/A-Briefpapier aus dem Supportfall in der Vorschau", async () => {
    const { backgroundInfo, removeBackground, saveBackground } = await import("../stammdaten/background.ts");
    await removeBackground("test-user");
    try {
      const pdf = new Uint8Array(await readFile(new URL("../stammdaten/test-fixtures/briefpapier-a4.pdf", import.meta.url)));
      await saveBackground("test-user", pdf);
      expect((await backgroundInfo())?.format).toBe("pdf");
      const result = await preview.documentPreview(input());
      expect(result.svg).toContain("data:image/png;base64,");
    } finally {
      await removeBackground("test-user");
    }
  });

  it("zeigt ungespeicherte Ränder sofort, aber nur neben einem Briefpapier und nur zulässige (#665)", async () => {
    const { removeBackground, saveBackground } = await import("../stammdaten/background.ts");
    const blatt = async (design: { backgroundMarginRight?: number }) => gesetzt((await preview.documentPreview(input({ design }))).svg);
    await removeBackground("test-user");
    expect(await blatt({ backgroundMarginRight: 55 })).toBe(await blatt({}));
    try {
      await saveBackground("test-user", new Uint8Array(await readFile(new URL("../stammdaten/test-fixtures/briefpapier-a4.pdf", import.meta.url))));
      const ohne = await blatt({});
      expect(await blatt({ backgroundMarginRight: 55 })).not.toBe(ohne);
      // Beim Tippen von „55“ steht kurz „5“ im Feld: Das Blatt bleibt, wie es ist
      expect(await blatt({ backgroundMarginRight: 5 })).toBe(ohne);
      expect(await blatt({ backgroundMarginRight: 99 })).toBe(ohne);
    } finally {
      await removeBackground("test-user");
    }
  });

  it("rechnet Summen wie beim Speichern", async () => {
    expect(text((await preview.documentPreview(input())).text)).toContain("238,00");
  });

  it("zeigt den Aufbewahrungshinweis nur bei gesetztem Haken neben dem freien Fußtext", async () => {
    const selected = input({ ...{ propertyRetention: true }, note: "Individueller Fußtext" });
    expect(selected).toMatchObject({ propertyRetention: true });
    const result = text((await preview.documentPreview(selected)).text);
    expect(result).toMatch(/§\s*14b/);
    expect(result).toContain("Individueller Fußtext");
    expect(text((await preview.documentPreview(input())).text)).not.toMatch(/§\s*14b/);
  });

  it("nummeriert Rechnung und Angebot gegliedert nur mit Schalter (#2259)", async () => {
    const lines = [
      { description: "Anfahrt", itemNumber: "", quantity: 1000, unit: "Psch.", unitPrice: 8000, taxRate: 1900 },
      { description: "Konzept", itemNumber: "", quantity: 1000, unit: "Psch.", unitPrice: 80000, taxRate: 1900, heading: "Website" },
    ];
    for (const kind of ["rechnung", "angebot"] as const) {
      const extra = { kind, lines, validUntil: kind === "angebot" ? "2026-11-30" : null };
      expect(text((await preview.documentPreview(input({ ...extra, groupedNumbering: true }))).text)).toMatch(/2\.1\s+Konzept/);
      expect(text((await preview.documentPreview(input(extra))).text)).not.toMatch(/2\.1\s+Konzept/);
    }
  });

  it("zeigt den Anteil der Arbeits-, Maschinen- und Fahrtkosten nur mit gekennzeichneter Position (#712)", async () => {
    const lines = [
      { description: "Rauchwarnmelder", itemNumber: "", quantity: 1000, unit: "Stk.", unitPrice: 3100, taxRate: 1900 },
      { description: "Montage", itemNumber: "", quantity: 1000, unit: "Stk.", unitPrice: 800, taxRate: 1900, arbeitskosten: true },
    ];
    // 8,00 € netto + 19 % = 9,52 €
    expect(text((await preview.documentPreview(input({ lines }))).text).replace(/\s+/g, " ")).toContain("Fahrtkosten von 9,52 € inkl. USt");
    expect(text((await preview.documentPreview(input())).text)).not.toMatch(/§\s*35a/);
  });

  it.each(["rechnung", "angebot"] as const)("rechnet im Hinweis zu § 35a EStG nur den Arbeitsanteil der Position (%s, #3620)", async (kind) => {
    const teils = { description: "Rauchwarnmelder", quantity: 3000, unit: "Stk.", unitPrice: 4000, taxRate: 1900, arbeitskosten: true };
    const lines = [{ ...teils, arbeitsanteil: { kind: "betrag" as const, value: 2400 } }];
    // 3 × 24,00 € netto + 19 % = 85,68 €
    expect(text((await preview.documentPreview(input({ kind, lines }))).text).replace(/\s+/g, " ")).toContain("Fahrtkosten von 85,68 € inkl. USt");
  });

  it("zeigt ungespeicherte Gestaltung, ohne etwas zu speichern", async () => {
    const standard = await preview.documentPreview(input());
    const farbig = await preview.documentPreview(input({ design: { accent: "#9B1C1C" } }));
    expect(gesetzt(farbig.svg)).not.toBe(gesetzt(standard.svg));
    const danach = await preview.documentPreview(input());
    expect(gesetzt(danach.svg)).toBe(gesetzt(standard.svg));
  });

  it("setzt ungespeicherte Optionen des eingebauten Layouts, ohne sie zu speichern", async () => {
    const { assignLayout } = await import("../stammdaten/layouts.ts");
    const { loadDesign } = await import("../stammdaten/letterhead.ts");
    await assignLayout("test", "rechnung", { kind: "eingebaut", id: "atelier" });
    try {
      const unten = await preview.documentPreview(input());
      const rechts = await preview.documentPreview(input({ design: { layoutOptions: { atelier: { fuss: "rechts" } } } }));
      expect(gesetzt(rechts.svg)).not.toBe(gesetzt(unten.svg));
      expect((await loadDesign()).layoutOptions).toEqual({});
    } finally {
      await assignLayout("test", "rechnung", { kind: "eingebaut", id: "klar" });
    }
  });

  it("setzt Angebote mit optionalen Positionen und Zahlungsplan", async () => {
    const result = await preview.documentPreview(
      input({
        kind: "angebot",
        validUntil: "2026-12-02",
        lines: [
          { description: "Hauptleistung", quantity: 1000, unit: "Psch.", unitPrice: 100000, taxRate: 1900 },
          { description: "Extra", quantity: 1000, unit: "Psch.", unitPrice: 5000, taxRate: 1900, kind: "optional" },
        ],
        plan: [{ label: "Anzahlung", due: "Bei Auftrag", share: { kind: "rest" } }],
      }),
    );
    expect(text(result.text)).toContain("Extra");
    expect(text(result.text)).toContain("Anzahlung");
    expect(text(result.text)).toContain("1.190,00");
  });

  it("zeigt die Textzeile einer Rechnung nach ihrer Position (#1210)", async () => {
    const position = { quantity: 1000, unit: "Psch.", unitPrice: 8000, taxRate: 1900 };
    const lines = [
      { ...position, description: "Wartung", textAfter: "Termin *nach* Absprache" },
      { ...position, description: "Anfahrt" },
    ];
    const blatt = text((await preview.documentPreview(input({ lines }))).text);
    const stellen = ["Wartung", "Termin nach Absprache", "Anfahrt"].map((wort) => blatt.indexOf(wort));
    expect(stellen).not.toContain(-1);
    expect(stellen).toEqual([...stellen].sort((a, b) => a - b));
  });

  it("setzt im Angebot Überschrift, Zwischensumme und ausgeblendete Preise wie im PDF (#2084)", async () => {
    const result = text(
      (
        await preview.documentPreview(
          input({
            kind: "angebot",
            validUntil: "2026-12-02",
            lines: [
              {
                description: "Konzept",
                quantity: 1000,
                unit: "Psch.",
                unitPrice: 80000,
                taxRate: 1900,
                heading: "Paket Website",
                textAfter: "inkl. *Workshop*",
                hidePrice: true,
              },
              { description: "Gestaltung", quantity: 1000, unit: "Psch.", unitPrice: 120000, taxRate: 1900, hidePrice: true, subtotalAfter: true },
              { description: "Schulung", quantity: 5000, unit: "Std.", unitPrice: 9000, taxRate: 1900, heading: "Zusätzlich" },
            ],
          }),
        )
      ).text,
    );
    expect(result).toContain("Paket Website");
    expect(result).toContain("Zusätzlich");
    expect(result).toContain("inkl. Workshop");
    expect(result).toMatch(/Zwischensumme: 2\.000,00\s€/);
    // Einzelpreis und Betrag der ausgeblendeten Positionen stehen nicht auf dem Blatt
    expect(result).not.toContain("1.200,00");
  });

  it("zeigt Abzüge und Stornos mit negativen Beträgen", async () => {
    const result = await preview.documentPreview(
      input({
        kind: "storno",
        corrects: { number: "2026-000", issueDate: "2026-10-01" },
        lines: [{ description: "Storno", quantity: 1000, unit: "Psch.", unitPrice: -5000, taxRate: 1900 }],
      }),
    );
    expect(text(result.text)).toContain("2026-000");
  });

  it("Korrektur: Steuer aus dem Gesamtstand der Rechnung, wie beim Festschreiben (#2079)", async () => {
    // Rechnung 100,00 €: −0,50 € für sich −0,10 € Steuer, auf dem Stand 99,50 € → 18,91 € nur −0,09 €
    const result = await preview.documentPreview(
      input({
        kind: "korrektur",
        corrects: { number: "2026-000", issueDate: "2026-10-01" },
        lines: [{ description: "Nachlass", quantity: 1000, unit: "Psch.", unitPrice: -50, taxRate: 1900 }],
        correctionBasis: [{ rate: 1900, base: 10_000, tax: 1_900 }],
      }),
    );
    expect(text(result.text)).toContain("0,59");
    expect(text(result.text)).not.toContain("0,60");
  });

  it("Schlussrechnung: Gesamtrabatt ohne die Abzüge der Abschlagsrechnungen, wie im Editor und beim Speichern", async () => {
    const abschlag = "00000000-0000-4000-8000-000000000001";
    const lines = [
      { description: "Hauptleistung", quantity: 1000, unit: "Psch.", unitPrice: 100000, taxRate: 1900 },
      { description: "Abzüglich Abschlagsrechnung 2026-001", quantity: 1000, unit: "Psch.", unitPrice: -30000, taxRate: 1900, deductionOf: abschlag },
    ] as const;
    const discount = { kind: "prozent", value: 1000 } as const;
    expect(computeInvoice([...lines], "netto", discount).totals.gross).toBe(71400);
    const result = await preview.documentPreview(input({ variant: "schluss", discount, lines: lines.map((line) => ({ ...line })) }));
    expect(text(result.text)).toContain("714,00");
  });

  it("nimmt ein unfertiges Zahlungsziel an, wie es der Editor schickt (Number des Feldtexts)", () => {
    for (const feld of ["14 Tage", "1,5", "-"]) {
      expect(() => input({ paymentTermDays: Number(feld) }), `Zahlungsziel „${feld}“`).not.toThrow();
    }
  });

  it("nimmt eine Skontofrist über 120 Tagen an, wie sie der Editor beim Tippen durchlässt, und lässt sie weg", async () => {
    const result = await preview.documentPreview(input({ skonto: [{ days: 150, percent: 200 }] }));
    expect(text(result.text)).not.toContain("Skonto");
  });

  it("lässt bei ungültigem Zahlungsziel die Fälligkeit leer, auch in Platzhaltern (#2849)", async () => {
    const result = await preview.documentPreview(input({ dueDate: "", paymentTermDays: 0, intro: "Fälligkeit: [{faellig}]" }));
    expect(result.pages).toBe(1);
    expect(text(result.text)).toContain("Fälligkeit: []");
    expect(text(result.text)).not.toContain("Bitte überweisen");
    const englisch = text((await preview.documentPreview(input({ language: "en", dueDate: "", intro: "Due: [{faellig}]" }))).text);
    expect(englisch).toContain("Due: []");
    expect(englisch).not.toContain("Please transfer");
    const sofort = text((await preview.documentPreview(input({ dueDate: "2026-11-02", paymentTermDays: 0 }))).text);
    expect(sofort).toContain("bis zum 02.11.2026");
    const vierzehn = text((await preview.documentPreview(input())).text);
    expect(vierzehn).toContain("bis zum 16.11.2026");
  });

  it("Lastschrift bleibt bei leerer Fälligkeit renderbar und nennt keinen Einzugstag (#2849)", async () => {
    const { createContact } = await import("../stammdaten/contacts.ts");
    const { createMandate } = await import("../stammdaten/sepa-mandate.ts");
    const contact = await createContact("test", {
      kundennummer: "PV-2867",
      name: "Vorschaukunde",
      strasse: "Testweg 1",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "vorschau@example.test",
      ustId: "",
      iban: "DE02120300000000202051",
      leitwegId: "",
      defaultFormat: null,
    });
    const sepaMandateId = await createMandate(
      "test",
      contact.id,
      {
        reference: "PV-2867",
        signedOn: "2026-10-01",
        scheme: "CORE",
        firstSequence: "FRST",
        debtorName: "Vorschaukunde",
        debtorIban: "DE02120300000000202051",
      },
      "2026-11-02",
    );
    const result = await preview.documentPreview(input({ contactId: contact.id, sepaMandateId, dueDate: "", paymentTermDays: 0 }));
    expect(result.pages).toBe(1);
    expect(text(result.text)).not.toContain("ziehen wir am");
    const valid = await preview.documentPreview(input({ contactId: contact.id, sepaMandateId }));
    expect(text(valid.text)).toContain("ziehen wir am 16.11.2026");
  });

  it("zeigt die abweichende Lieferanschrift in der Vorschau der Rechnung, eine unfertige noch nicht (#913)", async () => {
    const lager = { name: "Lager Süd", adresszusatz: "Tor 3", strasse: "Lagerweg 7", plz: "80331", ort: "München", land: "DE" };
    expect(text((await preview.documentPreview(input({ deliveryAddress: lager }))).text)).toContain("Lagerweg 7");
    const unfertig = text((await preview.documentPreview(input({ deliveryAddress: { ...lager, ort: "" } }))).text);
    expect(unfertig).not.toContain("Lagerweg 7");
  });
});
