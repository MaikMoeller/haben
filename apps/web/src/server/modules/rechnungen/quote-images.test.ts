import { STANDARD_LAYOUT_ID } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { pdfOf } from "../../test-erzeugtes-pdf.ts";
import { testPng } from "../../test-bilder.ts";
import type { QuoteDraftInput } from "./quote-draft-schema.ts";

/* Bilder der Artikel an den Positionen eines Angebots (#3342): kopiert wird der SHA-256, die Datei bleibt, solange sie jemand nutzt */
describe.skipIf(!testDatabaseUrl)("Artikelbilder im Angebot (Postgres)", () => {
  let r: typeof import("./index.ts");
  let s: typeof import("../stammdaten/index.ts");
  let dbModul: typeof import("../../db/index.ts");
  let storage: typeof import("../../storage.ts");
  let api: typeof import("../api/index.ts");
  let mcp: typeof import("../mcp/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const GRUEN = testPng(40, 30);
  const ROT = testPng(30, 40, [200, 30, 30]);
  const artikel = { description: "Switch 24 Port", unit: "Stk.", unitPrice: 19_900, taxRate: 1900 as const };
  let contactId: string;
  let artikelId: string;
  let gruen: string;

  const position = (mehr: Partial<QuoteDraftInput["lines"][number]> = {}) => ({
    description: "Switch 24 Port",
    quantity: 1000,
    unit: "Stk.",
    unitPrice: 19_900,
    taxRate: 1900 as const,
    ...mehr,
  });
  const entwurf = (...lines: QuoteDraftInput["lines"]): QuoteDraftInput => ({
    contactId,
    issueDate: "2026-10-01",
    validUntil: "2026-10-31",
    serviceFrom: null,
    serviceTo: null,
    note: "",
    lines,
  });
  const liegt = (sha256: string) =>
    storage.loadFile(sha256).then(
      () => true,
      () => false,
    );
  const bilder = async (id: string) => (await r.getQuote(id))!.lines.map(({ imageSha256, hideImage }) => ({ imageSha256, hideImage }));
  const gespeichertesPdf = async (id: string) => pdfOf((await r.getQuote(id))!.quote);
  /** So viele Bilder stecken im PDF; ein Bild an zwei Positionen nur einmal */
  const imPdf = (pdf: Uint8Array) =>
    Buffer.from(pdf)
      .toString("latin1")
      .match(/\/Subtype\s*\/Image\b/g)?.length ?? 0;
  const vorschau = (...lines: QuoteDraftInput["lines"]) =>
    r.documentPreview(
      r.documentPreviewSchema.parse({
        ...entwurf(...lines),
        kind: "angebot",
        number: "",
        dueDate: "",
        paymentTermDays: 0,
        plan: [],
        intro: "",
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
      }),
    );
  const neuesBild = async (image: Uint8Array | null = null) => void (await s.updateArticle(actor, artikelId, artikel, undefined, image));

  beforeAll(async () => {
    sql = await setupTestDb({ echtePdf: true });
    r = await import("./index.ts");
    s = await import("../stammdaten/index.ts");
    storage = await import("../../storage.ts");
    dbModul = await import("../../db/index.ts");
    [api, mcp] = await Promise.all([import("../api/index.ts"), import("../mcp/index.ts")]);
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate beleg_layouts, mail_log, quote_lines, quotes, quote_number_counters, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, contact_versions, contacts, articles, article_discounts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 21)`;
    const contact = await s.createContact(actor, {
      kundennummer: "10001",
      name: "Nordwerk Software GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "einkauf@nordwerk.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: "xrechnung-cii",
    });
    contactId = contact.id;
    artikelId = (await s.createArticle(actor, artikel, [], GRUEN)).id;
    gruen = (await s.getArticle(artikelId))!.imageSha256!;
  });

  it("speichert das Bild und ob die Position es zeigt; ohne Bild bleiben beide Spalten leer", async () => {
    const { id } = await r.createQuoteDraft(
      actor,
      entwurf(position({ imageSha256: gruen }), position({ imageSha256: gruen, hideImage: true }), position(), position({ hideImage: true })),
    );
    expect(await bilder(id)).toEqual([
      { imageSha256: gruen, hideImage: null },
      { imageSha256: gruen, hideImage: true },
      { imageSha256: null, hideImage: null },
      { imageSha256: null, hideImage: null },
    ]);
    const { quote, lines } = (await r.getQuote(id))!;
    await r.updateQuoteDraft(actor, id, r.quoteDraftInputOf(quote, lines));
    expect((await bilder(id)).map(({ hideImage }) => hideImage)).toEqual([null, true, null, null]);
  });

  it("zeigt sichtbare Bilder im Entwurfs-PDF und im festgeschriebenen, ausgeblendete nicht", async () => {
    const { id } = await r.createQuoteDraft(actor, entwurf(position({ imageSha256: gruen }), position({ imageSha256: gruen, hideImage: true })));
    expect(imPdf((await r.quoteDraftPdf(id))!.pdf)).toBe(1);
    await r.finalizeQuote(actor, id);
    expect(imPdf(await gespeichertesPdf(id))).toBe(1);

    const ohne = await r.createQuoteDraft(actor, entwurf(position({ imageSha256: gruen, hideImage: true })));
    expect(imPdf((await r.quoteDraftPdf(ohne.id))!.pdf)).toBe(0);
  });

  it("eigene Layouts bekommen die Bilder als Dateien neben der Vorlage", async () => {
    const { startvorlage } = await import("@haben/dokumente");
    const layout = await s.createLayout(actor, { name: "Eigenes", art: "beleg", source: startvorlage("beleg") });
    if (!("id" in layout)) throw new Error("Die Startvorlage braucht keine Pakete.");
    await s.assignLayout(actor, "angebot", { kind: "eigen", id: layout.id });
    try {
      const { id } = await r.createQuoteDraft(actor, entwurf(position({ imageSha256: gruen })));
      expect(imPdf((await r.quoteDraftPdf(id))!.pdf)).toBe(1);
      expect((await vorschau(position({ imageSha256: gruen }))).svg).toContain("data:image/png;base64,");
    } finally {
      await s.assignLayout(actor, "angebot", { kind: "eingebaut", id: STANDARD_LAYOUT_ID });
    }
  });

  it("die Vorschau zeigt das Bild, solange es nicht ausgeblendet ist, aber keine fremden Dateien", async () => {
    const fremd = await storage.storeFile(ROT);
    const svg = async (line: QuoteDraftInput["lines"][number]) => (await vorschau(line)).svg;
    expect(await svg(position({ imageSha256: gruen }))).toContain("data:image/png;base64,");
    expect(await svg(position({ imageSha256: gruen, hideImage: true }))).not.toContain("<image");
    expect(await svg(position({ imageSha256: fremd }))).not.toContain("<image");
  });

  it("zu viele große Bilder: sagt es mit einem Weg heraus, statt ein PDF zu setzen, das durch keine E-Mail passt", async () => {
    const { withLineImages, QUOTE_IMAGES_BYTES } = await import("./quote-images.ts");
    expect(QUOTE_IMAGES_BYTES).toBe(10 * 1024 * 1024);
    // Prüft nur Größen: Die Dateien sind keine Bilder, stehen aber an Artikeln
    const hashes: string[] = [];
    for (let i = 0; i < 21; i++) {
      const sha256 = await storage.storeFile(new Uint8Array(512 * 1024).fill(i));
      hashes.push(sha256);
      await sql`update articles set image_sha256 = ${sha256} where id = ${(await s.createArticle(actor, { ...artikel, description: `Artikel ${i}` })).id}`;
    }
    const lines = hashes.map((imageSha256) => ({ imageSha256, hideImage: false }));
    const doc = { lines: [] } as unknown as Parameters<typeof withLineImages>[1];
    await expect(withLineImages(dbModul.db, doc, lines)).rejects.toThrow("Die Bilder im Angebot sind zusammen größer als 10 MB. Blende einige aus.");
    await expect(withLineImages(dbModul.db, doc, lines.slice(1))).resolves.toEqual(doc);
  });

  it("ein festgeschriebenes Angebot behält Bild und PDF, wenn der Artikel ein anderes oder keins mehr hat", async () => {
    const { id } = await r.createQuoteDraft(actor, entwurf(position({ imageSha256: gruen })));
    await r.finalizeQuote(actor, id);
    const vorher = await gespeichertesPdf(id);
    await neuesBild(ROT);
    await neuesBild();
    expect(await bilder(id)).toEqual([{ imageSha256: gruen, hideImage: null }]);
    expect(await liegt(gruen)).toBe(true);
    expect(await gespeichertesPdf(id)).toEqual(vorher);
  });

  it("Kopie und Revision nehmen Bild und Schalter mit, auch ohne den Artikel", async () => {
    const { id } = await r.createQuoteDraft(actor, entwurf(position({ imageSha256: gruen }), position({ imageSha256: gruen, hideImage: true })));
    await r.finalizeQuote(actor, id);
    await neuesBild();
    for (const revision of [false, true]) {
      const kopie = await r.copyQuote(actor, id, "2026-10-05", revision);
      expect(await bilder(kopie.id)).toEqual(await bilder(id));
    }
  });

  it("eine Rechnung oder Auftragsbestätigung aus dem Angebot hat keine Bilder, das Angebot behält sie", async () => {
    const { id } = await r.createQuoteDraft(actor, entwurf(position({ imageSha256: gruen })));
    await r.finalizeQuote(actor, id);
    await r.setQuoteDecision(actor, id, "angenommen");
    expect(imPdf((await r.confirmationPdf(id)).pdf)).toBe(0);
    const invoice = await r.quoteToInvoice(actor, id, "2026-10-06");
    expect(imPdf((await r.invoiceDraftPdf(invoice.id))!.pdf)).toBe(0);
    expect(await bilder(id)).toEqual([{ imageSha256: gruen, hideImage: null }]);
  });

  it("PATCH der REST-API lässt Bild und Schalter ohne lines stehen, mit lines fallen sie weg wie Rabatte", async () => {
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber') on conflict do nothing`;
    await mcp.setMcpEnabled(actor, true);
    const { token } = await mcp.createMcpToken({ name: "Artikelbilder", days: 30, scopes: ["angebote:entwuerfe"] }, new Date(), actor);
    const { id } = await r.createQuoteDraft(actor, entwurf(position({ imageSha256: gruen, hideImage: true })));
    const patch = async (body: object) => {
      const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
      const request = new Request(`http://localhost:3000/api/v1/angebote/${id}`, { method: "PATCH", headers, body: JSON.stringify(body) });
      return (await api.handleApiRequest(request)).status;
    };

    expect(await patch({ note: "Preise netto ab Werk." })).toBe(200);
    expect(await bilder(id)).toEqual([{ imageSha256: gruen, hideImage: true }]);
    expect(await patch({ lines: [position({ imageSha256: gruen })] })).toBe(400);
    expect(await patch({ lines: [position()] })).toBe(200);
    expect(await bilder(id)).toEqual([{ imageSha256: null, hideImage: null }]);
  });

  it("löscht die Datei erst, wenn weder Artikel noch Angebot sie nutzt", async () => {
    const { id } = await r.createQuoteDraft(actor, entwurf(position({ imageSha256: gruen })));
    const zweites = await r.createQuoteDraft(actor, entwurf(position({ imageSha256: gruen })));
    await neuesBild();
    expect(await liegt(gruen)).toBe(true);
    // Position ohne das Bild gespeichert: Nur das zweite Angebot nutzt es noch
    await r.updateQuoteDraft(actor, id, entwurf(position()));
    expect(await liegt(gruen)).toBe(true);
    await r.deleteQuoteDraft(actor, zweites.id);
    expect(await liegt(gruen)).toBe(false);
  });

  it("nimmt nur Bilder, die schon an einem Artikel oder Angebot stehen, nicht irgendeine Datei aus dem Speicher", async () => {
    const fremd = await storage.storeFile(ROT);
    await expect(r.createQuoteDraft(actor, entwurf(position(), position({ imageSha256: fremd })))).rejects.toThrow(/Position 2: Das Bild gibt es nicht mehr/);
    const { id } = await r.createQuoteDraft(actor, entwurf(position()));
    await expect(r.updateQuoteDraft(actor, id, entwurf(position({ imageSha256: fremd })))).rejects.toThrow(/Position 1: Das Bild/);
    // Ausgeblendet steht es auf keinem Blatt: Die Position kommt ohne es an
    await r.updateQuoteDraft(actor, id, entwurf(position({ imageSha256: fremd, hideImage: true })));
    expect(await bilder(id)).toEqual([{ imageSha256: null, hideImage: null }]);
    await expect(r.createQuoteDraft(actor, entwurf(position({ imageSha256: "../../etc/passwd" })))).rejects.toThrow();
  });

  it("ein Entwurf bleibt speicherbar, wenn der Artikel sein Bild inzwischen verloren hat", async () => {
    const { id } = await r.createQuoteDraft(actor, entwurf(position({ imageSha256: gruen })));
    await neuesBild();
    await r.updateQuoteDraft(actor, id, entwurf(position({ imageSha256: gruen, quantity: 2000 })));
    expect(await bilder(id)).toEqual([{ imageSha256: gruen, hideImage: null }]);
    expect(await liegt(gruen)).toBe(true);
  });

  it("die Sperre schützt Bild und Schalter eines festgeschriebenen Angebots", async () => {
    const { id } = await r.createQuoteDraft(actor, entwurf(position({ imageSha256: gruen })));
    await r.finalizeQuote(actor, id);
    await expect(sql`update quote_lines set image_sha256 = null where quote_id = ${id}`).rejects.toThrow();
    await expect(sql`update quote_lines set hide_image = true where quote_id = ${id}`).rejects.toThrow();
  });
});
