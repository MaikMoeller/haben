import {
  WIRTSCHAFTSJAHR_KALENDERJAHR,
  ACCOUNTS,
  bwaZeitraum,
  depreciationAccount,
  EXPENSE_CATEGORIES,
  form01Zeile,
  form43Zeile,
  type Kontenrahmen,
} from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { LeseAnfrage } from "../../lese-route.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { AssetInput } from "../buchhaltung/assets.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

/*
 * Export der BWA (#1635) als CSV und PDF: Kopf aus den Firmendaten, Kontennachweis im Zeitraum, für Einzelunternehmen (Form 43)
 * und GmbH (Form 01), SKR03 und SKR04, Ist und Soll, je einmal statt in jeder Kombination. Die Route wie die Steuerberatung sie
 * abruft: im Nur-Lesen-Rahmen (lese-route.ts). Alle Daten sind erfunden.
 */

vi.mock("../../rollen.ts", () => ({ pruefeZugriff: async () => ({ id: "stb", name: "Kanzlei", email: "k@example.de", role: "steuerberatung" }) }));

const actor = "test-user";
const maerz = bwaZeitraum("monat", 2026, 3, WIRTSCHAFTSJAHR_KALENDERJAHR);

function dkbCsv(rows: string[][]) {
  const header = `"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n`;
  const columns = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  return new TextEncoder().encode(`${header + columns + rows.map((r) => r.map((c) => `"${c}"`).join(";")).join("\n")}\n`);
}
const umsatz = (date: string, purpose: string, amount: string) => [
  date,
  date,
  "Gebucht",
  "Nordwerk",
  "Lindgrün",
  purpose,
  "Umsatz",
  "DE02100100100006820101",
  amount,
  "",
  "",
  "",
];

/** Breite der ersten Seite in Punkt, aus der MediaBox im PDF (ohne pdf-lib, das nur @haben/dokumente kennt) */
async function seitenbreite(antwort: Response) {
  const text = new TextDecoder("latin1").decode(await antwort.arrayBuffer());
  return Math.round(Number(/\/MediaBox \[0 0 ([\d.]+) /.exec(text)?.[1]));
}

// Kamera: linear 48 Monate ab März, 50 € im Monat
const kamera = {
  name: "Kamera",
  kind: "sonstiges",
  method: "linear",
  acquisitionDate: "2026-03-10",
  cost: 240_000,
  usefulLifeMonths: 48,
  openingDate: null,
  openingBookValue: null,
  disposalDate: null,
  note: "",
} as unknown as AssetInput;

describe.skipIf(!testDatabaseUrl)("Export der BWA (Postgres, #1635)", () => {
  let sql: postgres.Sql;
  let documents: typeof import("../belege/documents.ts");
  let assets: typeof import("../buchhaltung/assets.ts");
  let bwa: typeof import("./bwa.ts");
  let bwaExport: typeof import("./bwa-export.ts");
  let bank: typeof import("../bank/index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let docSeq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("../belege/documents.ts");
    assets = await import("../buchhaltung/assets.ts");
    bwa = await import("./bwa.ts");
    bwaExport = await import("./bwa-export.ts");
    bank = await import("../bank/index.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function reset(versteuerung: "ist" | "soll", kontenrahmen: Kontenrahmen, rechtsform: string) {
    await leeren(sql)`truncate iab_zuordnungen, iab_abzuege, asset_depreciations, assets, allocations, bank_transactions, bank_imports, bank_accounts,
      journal_lines, journal_entries, document_amounts, documents, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts,
      company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen, rechtsform)
      values (1, 'Lindgrün Gestaltung', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, ${rechtsform})`;
  }

  /** Gebuchter Beleg, privat bezahlt: zählt am Belegdatum */
  async function beleg(date: string, net: number, category: "edv" | "software") {
    docSeq++;
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, docSeq % 256, 8, 9]), filename: `b${docSeq}.jpg` });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Rechenzentrum Süd",
        supplierUstId: "",
        invoiceNumber: `R${docSeq}`,
        documentDate: date,
        dueDate: null,
        category,
        payment: "privat",
        note: "",
        amounts: [{ taxRate: 1900, net, tax: Math.round(net * 0.19) }],
        privateShare: 0,
        reverseCharge: null,
      }),
    );
    await documents.bookDocument(actor, id);
  }

  /** Rechnung mit 19 % und 7 % im Februar, im März zur Hälfte bezahlt, und die Umsatzsteuer-Vorauszahlung im März */
  async function erloeseUndSteuer() {
    const { id: contactId } = await contacts.createContact(actor, {
      kundennummer: "",
      name: "Nordwerk Software GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "a@b.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const draft = await invoices.createDraft(actor, {
      contactId,
      issueDate: "2026-02-20",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [
        { description: "Beratung", quantity: 1000, unit: "Psch." as const, unitPrice: 100_000, taxRate: 1900 },
        { description: "Fachbuch", quantity: 1000, unit: "Psch." as const, unitPrice: 20_000, taxRate: 700 },
      ],
    });
    const r = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    await bank.importStatement(
      actor,
      { bytes: dkbCsv([umsatz("10.03.26", `RE ${r.number}`, "702,00"), umsatz("12.03.26", "Finanzamt USt", "-500,00")]), filename: "maerz.csv" },
      null,
    );
    const txs = await sql<{ id: string; amount: number }[]>`select id, amount from bank_transactions`;
    const id = (amount: number) => txs.find((t) => t.amount === amount)!.id;
    await bank.allocate(actor, { kind: "invoice", transactionId: id(70_200), invoiceId: r.id, amount: 70_200 });
    await bank.allocate(actor, { kind: "ustVorauszahlung", transactionId: id(-50_000), amount: -50_000 });
  }

  async function datenAnlegen() {
    // Im Februar: kumuliert, aber nicht im Nachweis des März
    await beleg("2026-02-10", 3_000, "edv");
    await beleg("2026-03-05", 20_000, "edv");
    await beleg("2026-03-20", 5_000, "edv");
    // Im April: nicht im Nachweis des März
    await beleg("2026-04-02", 7_000, "edv");
    await assets.createAsset(actor, kamera);
  }

  const zeileVon = (e: { nachweis: readonly { key: string }[] }, key: string) =>
    e.nachweis.find((z) => z.key === key) as import("@haben/core").BwaNachweisZeile;

  for (const [kontenrahmen, versteuerung] of [
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const) {
    it(`Einzelunternehmen: Kopf, Zeilen wie die Seite, Kontennachweis je Konto und Anlage (${kontenrahmen}, ${versteuerung})`, async () => {
      await reset(versteuerung, kontenrahmen, "einzelunternehmen");
      await datenAnlegen();
      await erloeseUndSteuer();
      const e = await bwaExport.bwaExport({ zeitraum: maerz, vergleich: "vorjahr", leer: false }, "2026-04-03");
      expect([e.form, e.firma, e.kontenrahmen, e.versteuerung, e.stand]).toEqual(["form43", "Lindgrün Gestaltung", kontenrahmen, versteuerung, "2026-04-03"]);
      expect(e.zeilen).toEqual((await bwa.bwaBericht(maerz, "vorjahr", undefined, "2026-04-03")).zeilen);
      expect(e.afaAnteilig).toBe(true);

      const edvZeile = form43Zeile(kontenrahmen, "ausgabe:edv");
      expect(zeileVon(e, edvZeile).posten).toEqual([
        { konto: EXPENSE_CATEGORIES.edv[kontenrahmen], bezeichnung: EXPENSE_CATEGORIES.edv.label, betrag: 25_000 },
      ]);
      expect(zeileVon(e, "abschreibungen").posten).toEqual([{ konto: null, bezeichnung: "Kamera", betrag: 5_000, vermerk: "anteilig" }]);
      // Erlöse, Umsatzsteuer, Vorsteuer und die Zahlung an das Finanzamt je Konto der Buchungszeilen mit Name; die halbe
      // Zahlung zählt netto zur Hälfte auf die Erlöskonten der Rechnung, die Steuer auf ihre Steuerkonten
      const a = ACCOUNTS[kontenrahmen];
      const konten = (key: string) => zeileVon(e, key).posten.map((p) => [p.konto, p.betrag]);
      expect(konten("erloese")).toEqual([
        [a.erloese[700], 10_000],
        [a.erloese[1900], 50_000],
      ]);
      expect(konten("umsatzsteuer").map(([, betrag]) => betrag)).toEqual([700, 9_500]);
      expect(konten("vorsteuer")).toEqual([[a.vorsteuer[1900], 4_750]]);
      expect(konten("ustZahlung")).toEqual([[a.ustVorauszahlung, 50_000]]);
      for (const key of ["erloese", "umsatzsteuer", "vorsteuer", "ustZahlung", edvZeile])
        for (const p of zeileVon(e, key).posten) expect(p.konto && p.bezeichnung, `${key} ${p.konto}`).toBeTruthy();
      // Je Zeile ergibt der Nachweis den Betrag der Zeile; Zeilen ohne Beträge fehlen
      expect(e.nachweis.every((z) => z.posten.length > 0)).toBe(true);
      for (const z of e.nachweis)
        expect(
          z.posten.reduce((s, p) => s + p.betrag, 0),
          z.key,
        ).toBe(e.zeilen.find((w) => w.key === z.key)!.betrag);

      const csv = await bwaExport.bwaDatei({ zeitraum: maerz, vergleich: "vorjahr", leer: false }, "csv", "2026-04-03");
      expect(csv.filename).toBe("BWA-2026-03-Lindgrün-Gestaltung.csv");
      expect(csv.format === "csv" && csv.csv).toContain(
        `${zeileVon(e, edvZeile).label};${EXPENSE_CATEGORIES.edv[kontenrahmen]};${EXPENSE_CATEGORIES.edv.label};250,00;`,
      );
    }, 60_000);
  }

  it("Einzelunternehmen: freier Zeitraum über den Jahreswechsel, die Versteuerung des Jahres, in dem er endet (SKR03, ist → soll)", async () => {
    await reset("ist", "SKR03", "einzelunternehmen");
    // 2025 mit Buchung unter Ist, danach auf Soll umgestellt: 2025 bleibt Ist, 2026 ist Soll
    await beleg("2025-12-10", 3_000, "edv");
    await sql`update company set versteuerung = 'soll' where id = 1`;
    const zeitraum = { von: "2025-12-01", bis: "2026-01-31" };
    const e = await bwaExport.bwaExport({ zeitraum, vergleich: "keiner", leer: false }, "2026-02-03");
    expect(e.versteuerung).toBe("soll");
    const vorher = await bwaExport.bwaExport({ zeitraum: { von: "2025-12-01", bis: "2025-12-31" }, vergleich: "keiner", leer: false }, "2026-02-03");
    expect(vorher.versteuerung).toBe("ist");
  }, 60_000);

  it("Kleinunternehmer: im Kopf des Zeitraums, beim Wechsel im Zeitraum teils (SKR03, ist)", async () => {
    await reset("ist", "SKR03", "einzelunternehmen");
    // Vor dem Tag galt § 19 UStG, ab ihm die Regelbesteuerung
    await sql`update company set regelbesteuerung_ab = '2026-03-01' where id = 1`;
    const stand = async (von: string, bis: string) =>
      (await bwaExport.bwaExport({ zeitraum: { von, bis }, vergleich: "keiner", leer: false }, "2026-04-03")).kleinunternehmer;
    expect([await stand("2026-01-01", "2026-02-28"), await stand("2026-01-01", "2026-03-31"), await stand("2026-03-01", "2026-03-31")]).toEqual([
      "ganz",
      "teils",
      "nein",
    ]);
  }, 60_000);

  it("Einzelunternehmen: eine aufgehobene Zahlung an das Finanzamt hebt sich auch je Konto auf (SKR04, ist)", async () => {
    await reset("ist", "SKR04", "einzelunternehmen");
    await bank.importStatement(actor, { bytes: dkbCsv([umsatz("12.03.26", "Finanzamt USt", "-500,00")]), filename: "maerz.csv" }, null);
    const [tx] = await sql<{ id: string }[]>`select id from bank_transactions`;
    await bank.allocate(actor, { kind: "ustVorauszahlung", transactionId: tx!.id, amount: -50_000 });
    const [zuordnung] = await sql<{ id: string }[]>`select id from allocations where reverses_id is null`;
    await bank.reverseAllocation(actor, zuordnung!.id, "2026-03-20");
    const e = await bwaExport.bwaExport({ zeitraum: maerz, vergleich: "keiner", leer: false }, "2026-04-03");
    expect(e.zeilen.find((z) => z.key === "ustZahlung")?.betrag ?? 0).toBe(0);
    expect(zeileVon(e, "ustZahlung")).toBeUndefined();
  }, 60_000);

  it("Einzelunternehmen: Beleg mit Teilabzug der Vorsteuer, per Bank bezahlt: Vorsteuer und Kosten mit Konto aus dem Journal (SKR03, ist)", async () => {
    await reset("ist", "SKR03", "einzelunternehmen");
    docSeq++;
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, docSeq % 256, 8, 7]), filename: `t${docSeq}.jpg` });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Rechenzentrum Süd",
        supplierUstId: "",
        invoiceNumber: `T${docSeq}`,
        documentDate: "2026-03-05",
        dueDate: null,
        category: "edv",
        payment: "bank",
        note: "",
        vorsteuerAnteil: 5_000,
        amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }],
        privateShare: 0,
        reverseCharge: null,
      }),
    );
    await documents.bookDocument(actor, id);
    await bank.importStatement(actor, { bytes: dkbCsv([umsatz("10.03.26", "Rechnung T", "-119,00")]), filename: "teilabzug.csv" }, null);
    const [tx] = await sql<{ id: string }[]>`select id from bank_transactions`;
    await bank.allocate(actor, { kind: "document", documentId: id, transactionId: tx!.id, amount: -11_900 });
    const e = await bwaExport.bwaExport({ zeitraum: maerz, vergleich: "keiner", leer: false }, "2026-04-03");
    const a = ACCOUNTS.SKR03;
    const vorsteuer = await sql<{ account: string; betrag: number }[]>`select account, sum(debit - credit)::int as betrag from journal_lines
      where account = ${a.vorsteuer[1900]} group by account`;
    expect(vorsteuer[0]?.betrag).toBe(950);
    expect(zeileVon(e, "vorsteuer").posten).toEqual([{ konto: a.vorsteuer[1900], bezeichnung: expect.any(String), betrag: 950 }]);
    for (const p of zeileVon(e, form43Zeile("SKR03", "ausgabe:edv")).posten) expect(p.konto).not.toBeNull();
  }, 60_000);

  it("Einzelunternehmen: Bewirtung beim Konto voll wie im Kontenblatt mit Vermerk, auch mit Privatanteil aus dem Nebenbuch (SKR03, ist)", async () => {
    await reset("ist", "SKR03", "einzelunternehmen");
    const bewirtung = async (net: number, payment: "privat" | "bank", privateShare: number) => {
      docSeq++;
      const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, docSeq % 256, 8, 5]), filename: `w${docSeq}.jpg` });
      await documents.updateDocument(
        actor,
        id,
        mitKontierung({
          supplierName: "Ratskeller",
          supplierUstId: "",
          invoiceNumber: `W${docSeq}`,
          documentDate: "2026-03-05",
          dueDate: null,
          category: "bewirtung",
          payment,
          note: "",
          amounts: [{ taxRate: 1900, net, tax: Math.round(net * 0.19) }],
          privateShare,
          reverseCharge: null,
        }),
      );
      await documents.bookDocument(actor, id);
      return id;
    };
    await bewirtung(20_000, "privat", 0);
    const mitPrivatanteil = await bewirtung(10_000, "bank", 20);
    await bank.importStatement(actor, { bytes: dkbCsv([umsatz("10.03.26", "Ratskeller", "-119,00")]), filename: "bewirtung.csv" }, null);
    const [tx] = await sql<{ id: string }[]>`select id from bank_transactions`;
    await bank.allocate(actor, { kind: "document", documentId: mitPrivatanteil, transactionId: tx!.id, amount: -11_900 });
    const e = await bwaExport.bwaExport({ zeitraum: maerz, vergleich: "keiner", leer: false }, "2026-04-03");

    const konto = EXPENSE_CATEGORIES.bewirtung.SKR03;
    const betrag = (key: string) => e.zeilen.find((z) => z.key === key)!.betrag;
    const nichtAbziehbar = betrag("nichtAbziehbar");
    // 200 € und 80 € betrieblicher Teil von 100 €: 30 % sind 60 € und 24 € nicht abziehbar
    expect(nichtAbziehbar).toBe(8_400);
    expect(zeileVon(e, "werbeReise").posten).toEqual([
      { konto, bezeichnung: expect.any(String), betrag: betrag("werbeReise"), vermerk: "davon 84,00\u00a0€ nicht abziehbar" },
    ]);
    expect(betrag("werbeReise")).toBe(28_000);
    expect(zeileVon(e, "nichtAbziehbar").posten).toEqual([{ konto, bezeichnung: expect.any(String), betrag: nichtAbziehbar, vermerk: "nicht abziehbar" }]);
  }, 60_000);

  it("Einzelunternehmen: Verrechnung zweier Belege, Vorsteuer und Kosten je Konto der Belegzeilen (SKR04, soll)", async () => {
    await reset("soll", "SKR04", "einzelunternehmen");
    const { settleDocuments } = await import("../bank/verrechnung.ts");
    const perBank = async (date: string, net: number, taxRate: 1900 | 700, category: "edv" | "software") => {
      docSeq++;
      const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, docSeq % 256, 8, 6]), filename: `v${docSeq}.jpg` });
      await documents.updateDocument(
        actor,
        id,
        mitKontierung({
          supplierName: "Rechenzentrum Süd",
          supplierUstId: "",
          invoiceNumber: `V${docSeq}`,
          documentDate: date,
          dueDate: null,
          category,
          payment: "bank",
          note: "",
          amounts: [{ taxRate, net, tax: Math.round((net * taxRate) / 10_000) }],
          privateShare: 0,
          reverseCharge: null,
        }),
      );
      await documents.bookDocument(actor, id);
      return id;
    };
    // Die Gutschrift mit 7 %: Die Vorsteuer hebt sich nicht auf, sie steht auf beiden Vorsteuerkonten
    const rechnung = await perBank("2026-03-05", 10_000, 1900, "edv");
    const gutschrift = await perBank("2026-03-06", -3_000, 700, "software");
    await settleDocuments(actor, { documentId: rechnung, counterDocumentId: gutschrift, amount: 3_210, date: "2026-03-20", note: "verrechnet" });
    const e = await bwaExport.bwaExport({ zeitraum: maerz, vergleich: "keiner", leer: false }, "2026-04-03");
    const a = ACCOUNTS.SKR04;
    expect(
      zeileVon(e, "vorsteuer")
        .posten.map((p) => p.konto)
        .sort(),
    ).toEqual([a.vorsteuer[700], a.vorsteuer[1900]].sort());
    for (const z of e.nachweis) for (const p of z.posten) expect(p.konto, `${z.key} ${p.bezeichnung}`).not.toBeNull();
  }, 60_000);

  for (const [kontenrahmen, versteuerung] of [
    ["SKR03", "soll"],
    ["SKR04", "ist"],
  ] as const) {
    it(`GmbH: Form 01 mit Konten aus den Salden und den Anlagen darin (${kontenrahmen}, ${versteuerung})`, async () => {
      await reset(versteuerung, kontenrahmen, "gmbh");
      await datenAnlegen();
      const e = await bwaExport.bwaExport({ zeitraum: maerz, vergleich: "keiner", leer: true }, "2026-04-03");
      expect([e.form, e.kontenrahmen, e.versteuerung, e.vergleich, e.leer]).toEqual(["form01", kontenrahmen, versteuerung, null, true]);
      const edvKonto = EXPENSE_CATEGORIES.edv[kontenrahmen];
      const edv = zeileVon(e, form01Zeile(kontenrahmen, edvKonto)!);
      expect(edv.posten.map((p) => [p.konto, p.betrag])).toEqual([[edvKonto, 25_000]]);
      const afa = zeileVon(e, "abschreibungen");
      const afaKonto = depreciationAccount("sonstiges", "linear", kontenrahmen);
      expect(afa.posten.map((p) => [p.konto, p.betrag])).toEqual([[afaKonto, 5_000]]);
      expect(afa.davon).toEqual([{ konto: null, bezeichnung: "Kamera", betrag: 5_000, vermerk: "anteilig" }]);
      expect(e.nachweis.every((z) => z.posten.length > 0)).toBe(true);
      for (const z of e.nachweis)
        expect(
          z.posten.reduce((s, p) => s + p.betrag, 0),
          z.key,
        ).toBe(e.zeilen.find((w) => w.key === z.key)!.betrag);
    }, 60_000);
  }

  describe("Route /api/auswertungen/bwa/<format> für die Steuerberatung", () => {
    const abrufen = async (format: string, abfrage: string) => {
      const { Route } = await import("../../../routes/api/auswertungen/bwa.$format.ts");
      const { handlers } = Route.options.server as { handlers: { GET: (args: LeseAnfrage<"format">) => Promise<Response> } };
      return handlers.GET({ request: new Request(`http://localhost/api/auswertungen/bwa/${format}?${abfrage}`), params: { format } });
    };

    it("GmbH: PDF quer auf A4 als Download, nur lesend; die Auswahl wie auf der Seite", async () => {
      await reset("soll", "SKR04", "gmbh");
      await datenAnlegen();
      const antwort = await abrufen("pdf", "jahr=2026&zeitraum=q1&vergleich=vorperiode");
      expect(antwort.status).toBe(200);
      expect(antwort.headers.get("Content-Disposition")).toBe("attachment; filename*=UTF-8''BWA-2026-Q1-Lindgr%C3%BCn-Gestaltung.pdf");
      expect(await seitenbreite(antwort)).toBe(842);
    }, 60_000);

    it("Einzelunternehmen: CSV eines freien Zeitraums mit leeren Zeilen", async () => {
      await reset("ist", "SKR03", "einzelunternehmen");
      await datenAnlegen();
      // Der Name aus den Firmendaten mit Rechtsform, Leerraum und Zeichen, die Dateisysteme nicht erlauben, als „-“, Umlaute bleiben
      await sql`update company set name = ${" Müller & Söhne: Bau/Nord GmbH "} where id = 1`;
      const csv = await abrufen("csv", "jahr=2026&zeitraum=frei&von=2026-03-04&bis=2026-03-25&vergleich=keiner&leer=1");
      expect(decodeURIComponent(csv.headers.get("Content-Disposition")!)).toBe(
        "attachment; filename*=UTF-8''BWA-2026-03-04-bis-2026-03-25-Müller-&-Söhne-Bau-Nord-GmbH.csv",
      );
      const text = await csv.text();
      expect(text).toContain("Zeitraum;04.03.2026–25.03.2026");
      // „leer=1“: auch Zeilen ohne Beträge
      expect(text).toContain("Material- und Wareneinkauf;0,00;");
    }, 60_000);

    it.each([
      ["Trenner und Punkt am Ende", "Mustermann IT · Max Mustermann e.K.", "-Mustermann-IT-Max-Mustermann-e.K"],
      ["Sonderzeichen am Rand", '"Bau" – Nord?', "-Bau-Nord"],
      ["Strich mit nur einem Leerzeichen", "Müller -Söhne", "-Müller-Söhne"],
      ["Header und Pfad", 'Evil"\r\nBcc: x@example.com; filename="../x.exe', "-Evil-Bcc-x@example.com;-filename=-..-x.exe"],
      ["sehr langer Name", "ü".repeat(200), `-${"ü".repeat(92)}`],
      ["nur Sonderzeichen", "///", ""],
      ["ohne Namen", "", ""],
    ])(
      "Dateiname wie bei allen anderen Dateien (#2535): %s",
      async (_, name, ende) => {
        await reset("ist", "SKR03", "einzelunternehmen");
        await sql`update company set name = ${name} where id = 1`;
        const header = (await abrufen("csv", "jahr=2026&zeitraum=q1&vergleich=keiner")).headers.get("Content-Disposition")!;
        expect(header).toMatch(/^attachment; filename\*=UTF-8''[A-Za-z0-9\-._~!%]+$/);
        expect(decodeURIComponent(header.split("''")[1]!)).toBe(`BWA-2026-Q1${ende}.csv`);
      },
      60_000,
    );

    it.each([
      ["xlsx", "jahr=2026&zeitraum=m3", 404],
      ["csv", "jahr=2026&zeitraum=woche", 404],
      ["csv", "jahr=2026&zeitraum=frei&von=2026-03-10&bis=2026-03-01", 400],
      ["csv", "jahr=2026&zeitraum=frei&von=2020-01-01&bis=2026-03-01", 400],
    ])("%s?%s ergibt %i", async (format, abfrage, status) => {
      expect((await abrufen(format, abfrage)).status).toBe(status);
    });
  });
});
