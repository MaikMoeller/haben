import { readFileSync } from "node:fs";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { mapContact, mapPayments, mapSalesDocument, mapVoucher } from "../map.ts";
import { itemTax, webBookkeepingVoucher, webContact, webPayments, webSalesDocument, webStatus } from "./convert.ts";
import { webEntrySchema, type WebEntry } from "./schema.ts";
import { LexwareWebExportError, readWebExport, webExportSource } from "./source.ts";

const raw = (name: string): unknown => JSON.parse(readFileSync(new URL(`../../../test-fixtures/lexoffice-web/${name}`, import.meta.url), "utf8"));
const entry = (name: string): WebEntry => webEntrySchema.parse({ files: [], ...(raw(name) as object) });

const SALES = entry("sales-invoice.json");
const PURCHASE = entry("purchase-gross.json");
const CREDIT_NOTE = entry("purchase-creditnote-net.json");
const FINANCIAL = entry("financial-purchase.json");
const FINANCIAL_PRIVATE = entry("financial-private.json");
const CONTACTS = raw("contacts.json") as Parameters<typeof webContact>[0][];

describe("Umrechnung der Web-Oberfläche in die Form der Public API", () => {
  it("Rechnung: Beträge, Steuer je Satz, Leistungszeitraum und Anschrift", () => {
    const voucher = mapSalesDocument("invoice", webSalesDocument(SALES), SALES.list.entityId);
    expect(voucher).toMatchObject({
      type: "invoice",
      direction: "einnahme",
      number: "RE0042",
      date: "2025-11-03",
      dueDate: "2025-12-03",
      serviceFrom: "2025-10-01",
      serviceTo: "2025-10-31",
      status: "paid",
      contactLexofficeId: "c0000000-0000-4000-8000-000000000001",
      contactName: "Musterbau GmbH",
      net: 52500,
      tax: 9975,
      gross: 62475,
      taxes: [{ rate: 1900, net: 52500, tax: 9975 }],
      remark: "Vielen Dank für die gute Zusammenarbeit.",
    });
    const converted = webSalesDocument(SALES);
    expect(converted.taxConditions?.taxType).toBe("net");
    expect(converted.address).toMatchObject({ street: "Hauptstr. 1", zip: "10115", city: "Berlin", countryCode: "DE" });
  });

  it("Schlussrechnung: zählt den geforderten Betrag, die Abschläge zieht mapSalesDocument nicht noch einmal ab", () => {
    const closing = structuredClone(SALES);
    Object.assign(closing.document!.voucher, {
      claimedGrossAmount: 119,
      claimedNetAmount: 100,
      claimedTaxAmounts: [{ percent: 19, taxAmount: 19, amount: 119 }],
    });
    const voucher = mapSalesDocument("invoice", webSalesDocument(closing), closing.list.entityId);
    expect(voucher).toMatchObject({ net: 10000, tax: 1900, gross: 11900, taxes: [{ rate: 1900, net: 10000, tax: 1900 }] });
  });

  it("Ausgabe mit Bruttobeträgen: Steuer je Position herausgerechnet, Kategorien und Status", () => {
    const voucher = mapVoucher(webBookkeepingVoucher(PURCHASE), PURCHASE.list.entityId);
    expect(voucher).toMatchObject({
      type: "purchaseinvoice",
      direction: "ausgabe",
      number: "2025-4711",
      date: "2025-10-11",
      dueDate: "2025-10-25",
      status: "overdue",
      contactLexofficeId: "c0000000-0000-4000-8000-000000000002",
      gross: 13090,
      // 119,00 zu 19 %: 19,00; 11,90 zu 7 %: 0,7785 → 0,78
      tax: 1978,
      net: 11112,
      categories: [
        { categoryId: "cat-buero", net: 10000, tax: 1900, rate: 1900 },
        { categoryId: "cat-lit", net: 1112, tax: 78, rate: 700 },
      ],
      remark: "Bürobedarf und Buch",
    });
  });

  it("Ausgabenminderung mit Nettobeträgen: Steuer aufgeschlagen, Beträge negativ, ohne Kontakt", () => {
    const voucher = mapVoucher(webBookkeepingVoucher(CREDIT_NOTE), CREDIT_NOTE.list.entityId);
    expect(voucher).toMatchObject({
      type: "purchasecreditnote",
      gross: -5950,
      tax: -950,
      net: -5000,
      status: "paidoff",
      contactLexofficeId: null,
      contactName: "Bürohandel Nord",
    });
  });

  it("Steuer je Position: brutto herausgerechnet, netto aufgeschlagen, kaufmännisch gerundet, Vorzeichen bleibt", () => {
    expect(itemTax(11900, 19, true)).toBe(1900);
    expect(itemTax(1190, 7, true)).toBe(78);
    expect(itemTax(-1190, 7, true)).toBe(-78);
    expect(itemTax(5000, 19, false)).toBe(950);
    expect(itemTax(1000, 5.5, false)).toBe(55);
    expect(itemTax(1000, 0, true)).toBe(0);
  });

  it("Zahlungen: Stand-Zeilen fallen weg, „Sonstige Zahlung“ wird manualPayment, bezahlt am letzten Zahlungstag", () => {
    expect(mapPayments(webPayments(SALES))).toEqual({
      status: "balanced",
      openAmount: 0,
      paidDate: "2025-12-01",
      items: [
        { type: "partPaymentFinancialTransaction", date: "2025-11-20", amount: 60000 },
        { type: "manualPayment", date: "2025-12-01", amount: 2475 },
      ],
    });
    expect(mapPayments(webPayments(PURCHASE))).toEqual({ status: "openExpense", openAmount: -13090, paidDate: null, items: [] });
  });

  it("Buchung ohne Beleg: Vorsteuer aus dem Bruttobetrag, Gegenüber und Zweck aus dem Bankumsatz, gezahlt am Buchungstag", () => {
    const converted = webBookkeepingVoucher(FINANCIAL);
    expect(converted).toMatchObject({ ohneBeleg: true, privat: false });
    expect(mapVoucher(converted, FINANCIAL.list.entityId)).toMatchObject({
      type: "purchaseinvoice",
      direction: "ausgabe",
      number: "",
      date: "2026-06-28",
      status: "paid",
      contactName: "Autohaus Beispiel",
      gross: 25000,
      // 250,00 brutto zu 19 %: 39,92 Vorsteuer, wie in der Voranmeldung von Lexware Office
      tax: 3992,
      net: 21008,
      categories: [{ categoryId: "9eaf6ff8-fd89-11e1-a21f-0800200c9a66", net: 21008, tax: 3992, rate: 1900 }],
      fileIds: [],
      remark: "Buchung ohne Beleg: Ladekarte Juni",
    });
    // voucherPayments nennt 27.06. 22:00 UTC; maßgeblich ist der Buchungstag des Umsatzes
    expect(mapPayments(webPayments(FINANCIAL))).toEqual({
      status: "balanced",
      openAmount: 0,
      paidDate: "2026-06-28",
      items: [{ type: "partPaymentFinancialTransaction", date: "2026-06-28", amount: 25000 }],
    });
  });

  it("Buchung ohne Beleg: Privateinlage ist eine Einnahme ohne Steuer und als privat gekennzeichnet", () => {
    const converted = webBookkeepingVoucher(FINANCIAL_PRIVATE);
    expect(converted).toMatchObject({ ohneBeleg: true, privat: true, remark: "Buchung ohne Beleg" });
    expect(mapVoucher(converted, FINANCIAL_PRIVATE.list.entityId)).toMatchObject({ type: "salesinvoice", direction: "einnahme", gross: 25000, tax: 0 });
  });

  it("Buchung ohne Beleg: ohne Bankumsatz zählt der Zahlungstag in Berliner Zeit", () => {
    const withoutTransaction = structuredClone(FINANCIAL);
    withoutTransaction.financial!.transactions = [];
    expect(mapPayments(webPayments(withoutTransaction)).items).toEqual([{ type: "partPaymentFinancialTransaction", date: "2026-06-28", amount: 25000 }]);
  });

  it("Status: sepa_debit heißt in der Public API sepadebit", () => {
    expect(webStatus("sepa_debit")).toBe("sepadebit");
    expect(webStatus("paid")).toBe("paid");
    expect(webStatus(undefined)).toBe("");
  });

  it("Kontakte: Firma und Person, Rollen, Adresszusatz, E-Mail und Archiv", () => {
    expect(mapContact(webContact(CONTACTS[0]!))).toMatchObject({
      name: "Musterbau GmbH",
      kundennummer: "10001",
      lieferantennummer: null,
      strasse: "Hauptstr. 1",
      adresszusatz: "Hinterhaus",
      plz: "10115",
      ort: "Berlin",
      email: "rechnung@musterbau.example",
      ustId: "DE123456789",
      isCustomer: true,
      isVendor: false,
      archived: false,
    });
    expect(mapContact(webContact(CONTACTS[1]!))).toMatchObject({
      name: "Erika Beispiel",
      kundennummer: null,
      lieferantennummer: "70001",
      email: "erika@beispiel.example",
      isCustomer: false,
      isVendor: true,
      archived: true,
    });
  });
});

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const PDF = new TextEncoder().encode("%PDF-1.4\n%%EOF\n");

function part(options: { manifest?: object; entries?: Record<string, unknown>; files?: Record<string, Uint8Array> } = {}) {
  return zipSync({
    "manifest.json": encode({ format: "haben-lexware-web", version: 1, part: 1, createdAt: "2026-11-02T10:00:00.000Z", ...options.manifest }),
    "kontakte.json": encode(CONTACTS),
    ...Object.fromEntries(Object.entries(options.entries ?? {}).map(([id, value]) => [`belege/${id}.json`, encode(value)])),
    ...options.files,
  });
}

describe("Sicherung lesen", () => {
  const omitted = { drafts: 2, quotations: 3, orderConfirmations: 1, deliveryNotes: 4, other: 0 };

  it("liest die Gesamtzahlen der Sicherung einmal, auch wenn beide Teile sie enthalten", () => {
    const first = { name: "teil-01.zip", bytes: part({ manifest: { omitted } }) };
    const second = { name: "teil-02.zip", bytes: part({ manifest: { part: 2, omitted } }) };
    expect(readWebExport([second]).omitted).toEqual(omitted);
    expect(readWebExport([first, second]).omitted).toEqual(omitted);
  });

  it("zeigt bei einer älteren Sicherung keine erfundenen Gesamtzahlen", () => {
    const first = { name: "neu.zip", bytes: part({ manifest: { omitted } }) };
    const older = { name: "alt.zip", bytes: part({ manifest: { createdAt: "2026-11-01T10:00:00.000Z" } }) };
    expect(readWebExport([older]).omitted).toBeUndefined();
    expect(readWebExport([first, older]).omitted).toBeUndefined();
  });

  it("meldet einen ungültigen Zähler im Manifest", () => {
    const bytes = part({ manifest: { omitted: { ...omitted, drafts: -1 } } });
    expect(() => readWebExport([{ name: "teil-01.zip", bytes }])).toThrow(/manifest.json hat ein unerwartetes Format/);
  });

  const salesWithPdf = {
    ...(raw("sales-invoice.json") as object),
    files: [{ path: `dateien/${SALES.list.entityId}/1-RE0042.pdf`, role: "pdf", mimeType: "application/pdf", filename: "Rechnung_RE0042.pdf" }],
  };
  const purchaseWithFiles = {
    ...(raw("purchase-gross.json") as object),
    files: [
      { path: `dateien/${PURCHASE.list.entityId}/1-2025-4711.pdf`, role: "anhang", mimeType: "application/pdf", filename: "2025-4711.pdf" },
      { path: `dateien/${PURCHASE.list.entityId}/2-e.xml`, role: "xml", mimeType: "application/xml", filename: null },
    ],
  };

  it("liefert Kontakte, Belege, Dateien und Zahlungen über dieselbe Schnittstelle wie die API", async () => {
    const data = readWebExport([
      {
        name: "teil-01.zip",
        bytes: part({
          entries: { [SALES.list.entityId]: salesWithPdf, [PURCHASE.list.entityId]: purchaseWithFiles },
          files: {
            [`dateien/${SALES.list.entityId}/1-RE0042.pdf`]: PDF,
            [`dateien/${PURCHASE.list.entityId}/1-2025-4711.pdf`]: PDF,
            [`dateien/${PURCHASE.list.entityId}/2-e.xml`]: encode("<xml/>"),
          },
        }),
      },
    ]);
    const source = webExportSource(data);
    const contacts = [];
    for await (const c of source.contacts()) contacts.push(c.id);
    expect(contacts).toHaveLength(2);

    const list = [];
    for await (const item of source.voucherList(["invoice", "purchaseinvoice"])) list.push([item.voucherType, item.voucherNumber]);
    expect(list).toEqual([
      ["invoice", "RE0042"],
      ["purchaseinvoice", "2025-4711"],
    ]);

    const pdf = await source.salesDocumentPdf("invoice", SALES.list.entityId);
    expect(pdf).toMatchObject({ mimeType: "application/pdf", filename: "Rechnung_RE0042.pdf" });
    expect(await source.salesDocumentXml("invoice", SALES.list.entityId)).toBeNull();

    const voucher = await source.voucher(PURCHASE.list.entityId);
    expect(voucher.files).toEqual([`dateien/${PURCHASE.list.entityId}/1-2025-4711.pdf`, `dateien/${PURCHASE.list.entityId}/2-e.xml`]);
    expect(voucher).toMatchObject({ quelle: "lexware-web" });
    expect((await source.file(voucher.files![1]!)).mimeType).toBe("application/xml");
    expect((await source.payments(SALES.list.entityId))?.paymentStatus).toBe("balanced");
    expect((await source.postingCategories()).map((c) => c.name).sort()).toEqual(["Bürobedarf", "Fachliteratur"]);
  });

  it("liefert Buchungen ohne Beleg als Einnahme- und Ausgabebelege", async () => {
    const data = readWebExport([
      {
        name: "teil-01.zip",
        bytes: part({
          entries: {
            [FINANCIAL.list.entityId]: { ...(raw("financial-purchase.json") as object), files: [] },
            [FINANCIAL_PRIVATE.list.entityId]: { ...(raw("financial-private.json") as object), files: [] },
          },
        }),
      },
    ]);
    const source = webExportSource(data);
    const list = [];
    for await (const item of source.voucherList(["purchaseinvoice", "salesinvoice"])) list.push([item.voucherType, item.id]);
    expect(list).toEqual([
      ["purchaseinvoice", FINANCIAL.list.entityId],
      ["salesinvoice", FINANCIAL_PRIVATE.list.entityId],
    ]);
    expect(await source.voucher(FINANCIAL.list.entityId)).toMatchObject({ type: "purchaseinvoice", totalTaxAmount: 39.92, files: [] });
    expect((await source.payments(FINANCIAL.list.entityId))?.paymentItems).toHaveLength(1);
  });

  it("meldet Belege, die das Skript nicht laden konnte oder deren JSON nicht passt, als fehlgeschlagen", async () => {
    const data = readWebExport([
      {
        name: "teil-01.zip",
        bytes: part({
          manifest: { failed: [{ id: "x-1", type: "Invoice", number: "RE0007", message: "HTTP 500 bei /papyrus-rest/…" }] },
          entries: { "x-2": { list: { kaputt: true } } },
        }),
      },
    ]);
    const source = webExportSource(data);
    const list = [];
    for await (const item of source.voucherList(["invoice", "purchaseinvoice"])) list.push([item.id, item.voucherType, item.voucherNumber]);
    expect(list).toEqual([
      ["x-1", "invoice", "RE0007"],
      ["x-2", "purchaseinvoice", ""],
    ]);
    await expect(source.salesDocument("invoice", "x-1")).rejects.toThrow("In Lexware Office nicht geladen: HTTP 500 bei /papyrus-rest/…");
    await expect(source.voucher("x-2")).rejects.toThrow(/unerwartetes Format/);
  });

  it("ein späterer Teil mit dem Beleg ersetzt den Fehler aus einem früheren", () => {
    const data = readWebExport([
      { name: "a.zip", bytes: part({ manifest: { failed: [{ id: SALES.list.entityId, type: "Invoice", number: "RE0042", message: "Zeitüberschreitung" }] } }) },
      { name: "b.zip", bytes: part({ entries: { [SALES.list.entityId]: { ...(raw("sales-invoice.json") as object), files: [] } } }) },
    ]);
    expect(data.failures.size).toBe(0);
    expect(data.entries.has(SALES.list.entityId)).toBe(true);
  });

  it("ein späterer Teil, der einen schon gelesenen Beleg als fehlgeschlagen meldet, listet ihn nicht doppelt", async () => {
    const data = readWebExport([
      { name: "a.zip", bytes: part({ entries: { [SALES.list.entityId]: { ...(raw("sales-invoice.json") as object), files: [] } } }) },
      { name: "b.zip", bytes: part({ manifest: { failed: [{ id: SALES.list.entityId, type: "Invoice", number: "RE0042", message: "Zeitüberschreitung" }] } }) },
    ]);
    const list = [];
    for await (const item of webExportSource(data).voucherList(["invoice"])) list.push(item.id);
    expect(list).toEqual([SALES.list.entityId]);
    expect(data.failures.size).toBe(0);
  });

  it("lehnt fremde Dateien mit verständlicher Meldung ab", () => {
    const read = (bytes: Uint8Array) => () => readWebExport([{ name: "x.zip", bytes }]);
    expect(read(new TextEncoder().encode("kein zip"))).toThrow(new LexwareWebExportError("x.zip: keine gültige ZIP-Datei."));
    expect(read(zipSync({ "a.txt": encode("x") }))).toThrow(/manifest.json fehlt/);
    expect(read(part({ manifest: { format: "etwas-anderes" } }))).toThrow(/keine Sicherung aus dem Skript/);
    expect(read(part({ manifest: { version: 4 } }))).toThrow(/Version 4; diese Version von Haben liest bis Version 3/);
  });

  /**
   * ZIP mit je einem Byte Inhalt, dessen Verzeichnis die angegebenen entpackten Größen nennt. Nur nach diesen Angaben
   * entscheidet `unzipBegrenzt`, deshalb braucht der Test keine echte Bombe, die erst Hunderte MB packen müsste (#2089).
   */
  function angeblichGross(sizes: Record<string, number>): Uint8Array {
    const zip = zipSync(Object.fromEntries(Object.keys(sizes).map((name) => [name, new Uint8Array(1)])));
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    const eocdAt = zip.length - 22;
    let at = view.getUint32(eocdAt + 16, true);
    for (let i = 0; i < view.getUint16(eocdAt + 10, true); i++) {
      const nameLength = view.getUint16(at + 28, true);
      const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength));
      view.setUint32(at + 24, sizes[name]!, true);
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    return zip;
  }

  it("lehnt eine ZIP-Datei ab, die entpackt weit größer wird (Zip-Bombe), ohne sie zu entpacken", () => {
    const read = (bytes: Uint8Array) => () => readWebExport([{ name: "x.zip", bytes }]);
    const MiB = 1024 * 1024;
    expect(read(angeblichGross({ "dateien/gross.bin": 100 * MiB }))).toThrow(/entpackt viel größer als die ZIP-Datei/);
    // Auch viele kleine Einträge zählen zusammen: jeder für sich unter der Grenze, alle zusammen darüber
    const many = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`dateien/${i}.bin`, 10 * MiB]));
    expect(read(angeblichGross({ "dateien/0.bin": 10 * MiB }))).toThrow(/manifest.json fehlt/);
    expect(read(angeblichGross(many))).toThrow(/entpackt viel größer/);
  });

  it("lässt sich nicht mit gespeicherten Einträgen umgehen, die denselben Datenblock teilen und „0“ als Größe angeben", () => {
    // Ein gespeicherter Block von 1 MB, auf den 200 Verzeichniseinträge mit entpackter Größe 0 zeigen
    const base = zipSync({ a000: [new Uint8Array(1024 * 1024), { level: 0 }] });
    const view = new DataView(base.buffer, base.byteOffset, base.byteLength);
    const eocdAt = base.length - 22;
    const cdSize = view.getUint32(eocdAt + 12, true);
    const cdOffset = view.getUint32(eocdAt + 16, true);
    const entries = 200;
    const cd = new Uint8Array(cdSize * entries);
    for (let i = 0; i < entries; i++) {
      const entry = cd.subarray(i * cdSize, (i + 1) * cdSize);
      entry.set(base.subarray(cdOffset, cdOffset + cdSize));
      new DataView(entry.buffer, entry.byteOffset).setUint32(24, 0, true);
      entry.set(new TextEncoder().encode(`a${String(i).padStart(3, "0")}`), 46);
    }
    const eocd = base.slice(eocdAt);
    const eocdView = new DataView(eocd.buffer);
    eocdView.setUint16(8, entries, true);
    eocdView.setUint16(10, entries, true);
    eocdView.setUint32(12, cd.length, true);
    const bomb = new Uint8Array([...base.subarray(0, cdOffset), ...cd, ...eocd]);
    expect(() => readWebExport([{ name: "x.zip", bytes: bomb }])).toThrow(/entpackt viel größer als die ZIP-Datei/);
  });

  it("liest eine Sicherung mit großen, aber gewöhnlichen Dateien weiter", () => {
    const bytes = zipSync({ "manifest.json": encode("{}"), "dateien/gross.bin": new Uint8Array(10 * 1024 * 1024) });
    // Die Größe stört nicht: erst der Inhalt (hier ein leeres Manifest) wird bemängelt
    expect(() => readWebExport([{ name: "x.zip", bytes }])).toThrow(/unerwartetes Format/);
  });
});

describe("Artikel in der Sicherung", () => {
  const MATERIALS = raw("materials.json") as object[];
  const zip = (files: Record<string, unknown>, manifest: object = {}) => ({
    name: "teil-01.zip",
    bytes: zipSync(
      Object.fromEntries(
        Object.entries({
          "manifest.json": { format: "haben-lexware-web", version: 3, part: 1, createdAt: "2026-12-01T00:00:00.000Z", ...manifest },
          "kontakte.json": [],
          ...files,
        }).map(([name, value]) => [name, new TextEncoder().encode(JSON.stringify(value))]),
      ),
    ),
  });
  const read = async (part: ReturnType<typeof zip>) => {
    const titles: unknown[] = [];
    try {
      for await (const article of webExportSource(readWebExport([part])).articles()) titles.push(article.title);
    } catch (error) {
      return { titles, error: (error as Error).message };
    }
    return { titles, error: null };
  };

  it("liefert sie in der Form der Public API", async () => {
    const articles = [];
    for await (const article of webExportSource(readWebExport([zip({ "artikel.json": MATERIALS })])).articles()) articles.push(article);
    expect(articles).toMatchObject([
      {
        id: "a0000000-0000-4000-8000-000000000001",
        title: "Beratung",
        description: "Beratung vor Ort",
        articleNumber: "L-001",
        note: "Nur werktags",
        unitName: "Stunde",
        archived: false,
        price: { netPrice: 100, grossPrice: 119, leadingPrice: "NET", taxRate: 19 },
      },
      { title: "Fachbuch", unitName: "Stück", archived: true, price: { grossPrice: 21.4, leadingPrice: "GROSS", taxRate: 7 } },
    ]);
  });

  it("meldet, wenn das Skript die Artikel nicht laden konnte", async () => {
    expect(await read(zip({ "artikel.json": [] }, { articlesError: "HTTP 500" }))).toEqual({ titles: [], error: "In Lexware Office nicht geladen: HTTP 500" });
  });

  it("liefert die lesbaren und meldet den Rest", async () => {
    expect(await read(zip({ "artikel.json": [MATERIALS[0], { title: "ohne ID" }] }))).toEqual({
      titles: ["Beratung"],
      error: "1 Artikel in der Sicherung mit unerwartetem Format",
    });
  });

  it("eine Sicherung ohne Artikel (Version 2) bleibt gültig", async () => {
    expect(await read(zip({}, { version: 2 }))).toEqual({ titles: [], error: null });
  });
});
