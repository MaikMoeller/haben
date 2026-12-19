import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "./test-kontierung.ts";

/*
 * Geschenke über 50 € je Empfänger und Jahr (#2474): brutto als nicht abziehbare Betriebsausgabe auf SKR03 4635 bzw. SKR04
 * 6620, ohne Vorsteuer (§ 15 Abs. 1a UStG) auch bei voller Angabe am Beleg. Die EÜR führt den Betrag nur nachrichtlich
 * (Zeile 62, Kz 164); der Gewinn ist derselbe wie mit Privatanteil 100 %.
 */

const KONTEN = {
  SKR03: { geschenk: "4635", werbung: "4600", entnahme: "1800", verbindlichkeiten: "1600" },
  SKR04: { geschenk: "6620", werbung: "6600", entnahme: "2100", verbindlichkeiten: "3300" },
} as const;

type Position = { category: string; taxRate: 700 | 1900; net: number };

function dkbCsv(rows: string[][]) {
  const header = `"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n`;
  const columns = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  return new TextEncoder().encode(`${header + columns + rows.map((r) => r.map((c) => `"${c}"`).join(";")).join("\n")}\n`);
}

describe.skipIf(!testDatabaseUrl)("Nicht abziehbare Geschenke (Postgres, #2474)", () => {
  let documents: typeof import("./index.ts");
  let vat: typeof import("../umsatzsteuer/vat-figures.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  let abgleich: typeof import("../auswertungen/abgleich.ts");
  let annual: typeof import("../jahreserklaerung/annual.ts");
  let bank: typeof import("../bank/index.ts");
  let duplizieren: typeof import("./duplizieren.ts");
  let cancellation: typeof import("./cancellation.ts");
  let kst: typeof import("../koerperschaft/koerperschaft.ts");
  let ebilanz: typeof import("../jahreserklaerung/ebilanz.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let fileSeq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./index.ts");
    vat = await import("../umsatzsteuer/vat-figures.ts");
    reports = await import("../auswertungen/reports.ts");
    abgleich = await import("../auswertungen/abgleich.ts");
    annual = await import("../jahreserklaerung/annual.ts");
    bank = await import("../bank/index.ts");
    duplizieren = await import("./duplizieren.ts");
    cancellation = await import("./cancellation.ts");
    kst = await import("../koerperschaft/koerperschaft.ts");
    ebilanz = await import("../jahreserklaerung/ebilanz.ts");
    stammdaten = await import("../stammdaten/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function reset(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll", rechtsform = "einzelunternehmen") {
    await leeren(sql)`truncate document_cancellations, vat_returns, write_offs, allocations, bank_transactions, bank_imports, bank_accounts, cash_entries,
      asset_depreciations, assets, journal_lines, journal_entries, document_splits, document_amounts, documents, corporate_tax_inputs, year_closings, company cascade`;
    // Voller Vorsteuerabzug als Vorgabe der Firma: Das Geschenk darf trotzdem keine Vorsteuer ziehen
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, kleinunternehmer, rechtsform)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', ${versteuerung}, ${kontenrahmen}, false, ${rechtsform})`;
  }

  /** Präsentkorb für 100,00 € netto, 19,00 € Steuer; mit `splits` aufgeteilt */
  async function draft(options: { splits?: Position[]; amounts?: { taxRate: number; net: number; tax: number }[]; reverseCharge?: string } = {}) {
    fileSeq++;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, fileSeq % 256, Math.floor(fileSeq / 256), 72]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `geschenk-${fileSeq}.jpg` });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Feinkost Müller",
        supplierUstId: "",
        invoiceNumber: `FK-${fileSeq}`,
        documentDate: "2026-09-15",
        dueDate: null,
        category: options.splits ? "sonstiges" : "geschenkeNichtAbziehbar",
        payment: "bank",
        note: "",
        privateShare: 0,
        reverseCharge: options.reverseCharge ?? null,
        currency: "EUR",
        exchangeRate: null,
        amounts: options.amounts ?? [{ taxRate: 1900, net: 10_000, tax: 1_900 }],
        ...(options.splits ? { positions: options.splits } : {}),
        vorsteuerAnteil: 10_000,
      } as never),
    );
    return id;
  }

  async function pay(documentId: string, betrag: string) {
    await bank.importStatement(
      actor,
      {
        bytes: dkbCsv([["20.09.26", "20.09.26", "Gebucht", "Testfirma", "Feinkost Müller", "FK", "Ausgang", "DE02100100100006820101", betrag, "", "", ""]]),
        filename: `konto-${fileSeq}.csv`,
      },
      null,
    );
    const [transaction] = await sql`select id, amount from bank_transactions order by booking_date`;
    await bank.allocate(actor, { kind: "document", transactionId: transaction!.id as string, documentId, amount: transaction!.amount as number });
  }

  async function entryLines(documentId: string) {
    return sql`select l.account, l.debit, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_type = 'document' and e.source_id = ${documentId} and e.reverses_id is null order by l.account`;
  }

  const ausgabe = (euer: Awaited<ReturnType<typeof reports.euerForYear>>, key: string) => euer.ausgaben.find((l) => l.key === key)?.amount ?? 0;
  const issues = async (id: string) => {
    const saved = (await documents.getDocument(id))!;
    return documents.bookingIssues(saved.document, saved.amounts, "2026-09-20", saved.positionen);
  };

  for (const kontenrahmen of ["SKR03", "SKR04"] as const) {
    for (const versteuerung of ["ist", "soll"] as const) {
      const k = KONTEN[kontenrahmen];

      it(`${kontenrahmen}, ${versteuerung}: brutto auf ${k.geschenk}, keine Vorsteuer, EÜR nur nachrichtlich`, async () => {
        await reset(kontenrahmen, versteuerung);
        const id = await draft();
        expect(await issues(id)).toEqual([]);
        await documents.bookDocument(actor, id);

        expect(await entryLines(id)).toEqual(
          [
            { account: k.geschenk, debit: 11_900, credit: 0 },
            { account: k.verbindlichkeiten, debit: 0, credit: 11_900 },
          ].sort((a, b) => a.account.localeCompare(b.account)),
        );
        const september = await vat.computeVatFigures({ year: 2026, month: 9 });
        expect({ kz66: september.kz66, erlaeuterung: september.inputTax }).toEqual({ kz66: 0, erlaeuterung: [] });
        expect((await abgleich.vatAbgleich({ year: 2026, month: 9 })).zeilen.filter((z) => z.journal !== z.quelle)).toEqual([]);

        await pay(id, "-119,00");
        const euer = await reports.euerForYear(2026);
        expect({
          geschenk: ausgabe(euer, "ausgabe:geschenkeNichtAbziehbar"),
          vorsteuer: ausgabe(euer, "vorsteuer"),
          ausgaben: euer.totalAusgaben,
          gewinn: euer.gewinn,
          nachrichtlich: euer.geschenkeNichtAbziehbar,
        }).toEqual({ geschenk: 0, vorsteuer: 0, ausgaben: 0, gewinn: 0, nachrichtlich: 11_900 });
        expect((await abgleich.euerAbgleich(2026)).zeilen.filter((z) => z.journal !== z.quelle)).toEqual([]);
        // Anlage EÜR, Zeile 62 (Kz 164)
        expect((await annual.euerYear(2026)).figures.geschenkeNichtAbziehbar).toBe(11_900);
      });
    }
  }

  it("mit Privatentnahme zum selben Satz: keine Vorsteuer, die Entnahme brutto", async () => {
    await reset("SKR03", "soll");
    const id = await draft({
      splits: [
        { category: "geschenkeNichtAbziehbar", taxRate: 1900, net: 6_000 },
        { category: "privatentnahme", taxRate: 1900, net: 4_000 },
      ],
    });
    expect(await issues(id)).toEqual([]);
    await documents.bookDocument(actor, id);
    expect(await entryLines(id)).toEqual([
      { account: "1600", debit: 0, credit: 11_900 },
      { account: "1800", debit: 4_760, credit: 0 },
      { account: "4635", debit: 7_140, credit: 0 },
    ]);
  });

  it("mit einer abziehbaren Kategorie zum selben Satz: nicht buchbar", async () => {
    await reset("SKR04", "ist");
    const id = await draft({
      splits: [
        { category: "geschenkeNichtAbziehbar", taxRate: 1900, net: 6_000 },
        { category: "werbung", taxRate: 1900, net: 4_000 },
      ],
    });
    expect(await issues(id)).toContain(
      "Nicht abziehbare Geschenke haben keine Vorsteuer: Eine andere Position mit demselben Steuersatz braucht einen eigenen Beleg.",
    );
  });

  // Als Kleinunternehmer zieht keine Position Vorsteuer ab (§ 19 Abs. 1 Satz 4 UStG); neben dem Geschenk verliert die
  // andere Position zum selben Satz also nichts und der Beleg ist buchbar, beide brutto (Review #2837)
  it("Kleinunternehmer, mit einer anderen Kategorie zum selben Satz: buchbar, beide brutto", async () => {
    await reset("SKR03", "ist");
    await sql`update company set kleinunternehmer = true`;
    const id = await draft({
      splits: [
        { category: "geschenkeNichtAbziehbar", taxRate: 1900, net: 6_000 },
        { category: "werbung", taxRate: 1900, net: 4_000 },
      ],
    });
    const saved = (await documents.getDocument(id))!;
    const company = { rechtsform: "einzelunternehmen" as const, kleinunternehmer: true, ohneVorsteuerabzug: false };
    expect(documents.bookingIssues(saved.document, saved.amounts, "2026-09-20", saved.positionen, company)).toEqual([]);
    await documents.bookDocument(actor, id);
    expect(await entryLines(id)).toEqual([
      { account: "1600", debit: 0, credit: 11_900 },
      { account: "4600", debit: 4_760, credit: 0 },
      { account: "4635", debit: 7_140, credit: 0 },
    ]);
  });

  it("mit einer abziehbaren Kategorie zu einem anderen Satz: Vorsteuer nur für diese", async () => {
    await reset("SKR04", "soll");
    const id = await draft({
      amounts: [
        { taxRate: 1900, net: 10_000, tax: 1_900 },
        { taxRate: 700, net: 2_000, tax: 140 },
      ],
      splits: [
        { category: "geschenkeNichtAbziehbar", taxRate: 1900, net: 10_000 },
        { category: "literatur", taxRate: 700, net: 2_000 },
      ],
    });
    expect(await issues(id)).toEqual([]);
    await documents.bookDocument(actor, id);
    const september = await vat.computeVatFigures({ year: 2026, month: 9 });
    expect(september.kz66).toBe(140);
    expect(await entryLines(id)).toEqual(
      expect.arrayContaining([
        { account: "6620", debit: 11_900, credit: 0 },
        { account: "1401", debit: 140, credit: 0 },
      ]),
    );
  });

  // Review #3122, Runde 2: Den Schalter am Beleg setzt wirksameVorsteuer, sobald irgendein Satz etwas abzieht. Die Leser der
  // Voranmeldung aus den Belegen (vorsteuerAusBelegen, Skonto) lassen einen Beleg ohne Schalter ganz aus; von Hand: 7 % von
  // 20,00 € = 1,40 € Vorsteuer für die Literatur, 0 für das Geschenk
  for (const [kontenrahmen, versteuerung] of [
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const) {
    it(`${kontenrahmen}, ${versteuerung}: Geschenk und abziehbare Kategorie zu einem anderen Satz, Schalter an, Erläuterung zu Kz 66 mit 1,40 €`, async () => {
      await reset(kontenrahmen, versteuerung);
      const id = await draft({
        amounts: [
          { taxRate: 1900, net: 10_000, tax: 1_900 },
          { taxRate: 700, net: 2_000, tax: 140 },
        ],
        splits: [
          { category: "geschenkeNichtAbziehbar", taxRate: 1900, net: 10_000 },
          { category: "literatur", taxRate: 700, net: 2_000 },
        ],
      });
      await documents.bookDocument(actor, id);
      expect.soft(await sql`select vorsteuer_abzug from documents where id = ${id}`).toEqual([{ vorsteuer_abzug: true }]);
      const september = await vat.computeVatFigures({ year: 2026, month: 9 });
      expect({ kz66: september.kz66, erlaeuterung: september.inputTax.reduce((s, z) => s + z.tax, 0) }).toEqual({ kz66: 140, erlaeuterung: 140 });
    });
  }

  it("mit § 13b oder innergemeinschaftlichem Erwerb: nicht buchbar", async () => {
    await reset("SKR03", "ist");
    for (const reverseCharge of ["eu", "ig_erwerb"]) {
      const id = await draft({ reverseCharge });
      expect(await issues(id)).toContain("Nicht abziehbare Geschenke bucht Haben nicht mit § 13b oder innergemeinschaftlichem Erwerb.");
    }
  });

  it("das Duplikat eines gebuchten Geschenks erbt den Anteil 0 nicht", async () => {
    await reset("SKR03", "soll");
    const id = await draft();
    await documents.bookDocument(actor, id);
    const gebucht = await sql`select vorsteuer_anteil from document_amounts where document_id = ${id}`;
    fileSeq++;
    const kopie = await duplizieren.duplicateDocument(actor, id, {
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, fileSeq % 256, 73]),
      filename: "kopie.jpg",
    });
    const kopiert = await sql`select vorsteuer_anteil from document_amounts where document_id = ${kopie.id}`;
    expect({ gebucht: gebucht.map((r) => r.vorsteuer_anteil), kopiert: kopiert.map((r) => r.vorsteuer_anteil) }).toEqual({ gebucht: [0], kopiert: [null] });
  });

  it("Neu erfassen nach Storno: die als Werbung korrigierte Neuerfassung zieht die Vorsteuer (Review #2837)", async () => {
    await reset("SKR03", "soll");
    const id = await draft();
    await documents.bookDocument(actor, id);
    await cancellation.cancelDocument(actor, id, { reason: "War Werbung, kein Geschenk" }, "2026-09-16");
    const neu = await cancellation.reenterDocument(actor, id);
    // Die Belegseite speichert die Anteile je Satz, wie sie geladen sind (-beleg-felder.ts), mit der korrigierten Kategorie
    const geladen = (await documents.getDocument(neu))!;
    await documents.updateDocument(
      actor,
      neu,
      mitKontierung({
        ...(geladen.document as object),
        supplierName: "Feinkost Müller",
        supplierUstId: "",
        invoiceNumber: "FK-neu",
        documentDate: "2026-09-15",
        dueDate: null,
        category: "werbung",
        payment: "bank",
        note: "",
        privateShare: 0,
        reverseCharge: null,
        currency: "EUR",
        exchangeRate: null,
        amounts: geladen.amounts.map((a) => ({ taxRate: a.taxRate, net: a.net, tax: a.tax, vorsteuerAnteil: a.vorsteuerAnteil })),
      } as never),
    );
    await documents.bookDocument(actor, neu);
    const soll = await sql`select l.account, l.debit from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_type = 'document' and e.source_id = ${neu} and l.debit > 0 order by l.account`;
    expect(soll.map((l) => [l.account, l.debit])).toEqual([
      ["1576", 1_900],
      ["4600", 10_000],
    ]);
  });

  // GmbH mit SKR03, UG mit SKR04: Die Körperschaftsteuer rechnet das Geschenk hinzu, die E-Bilanz zeigt es als nicht abziehbar
  for (const [kontenrahmen, rechtsform] of [
    ["SKR03", "gmbh"],
    ["SKR04", "ug"],
  ] as const) {
    it(`${rechtsform}, ${kontenrahmen}: KSt-Hinzurechnung und E-Bilanz mit dem gebuchten Geschenk`, async () => {
      await reset(kontenrahmen, "soll", rechtsform);
      const id = await draft();
      await documents.bookDocument(actor, id);
      await pay(id, "-119,00");
      await kst.saveKapgAngaben(actor, 2026, { hebesatz: 400, verlustvortragKst: 0, verlustvortragGewst: 0 });
      const steuern = (await kst.kapgSteuernJahr(2026))!.steuern!;
      expect(steuern.hinzurechnungen.find((z) => z.text.startsWith("Nicht abziehbare Geschenke"))?.betrag).toBe(11_900);
      const { daten } = await ebilanz.ebilanzDaten(2026, await stammdaten.loadCompany());
      expect(daten.werte["is.netIncome.regular.operatingTC.otherCost.limitedDeductible.gifts.nondeductible"]).toBe(11_900);
    });
  }

  it("eigener Satz: keine Bestätigung nach § 24 UStG, wie beim Buchen ohne Vorsteuer (Selbstprüfung #2837)", async () => {
    await reset("SKR03", "soll");
    const id = await draft({ amounts: [{ taxRate: 1300, net: 10_000, tax: 1_300 }] });
    const saved = (await documents.getDocument(id))!;
    const company = { rechtsform: "einzelunternehmen" as const, kleinunternehmer: false, ohneVorsteuerabzug: false };
    expect(documents.bookingIssues(saved.document, saved.amounts, "2026-09-20", saved.positionen, company).filter((t) => t.includes("§ 24"))).toEqual([]);
    await documents.bookDocument(actor, id);
    expect(await entryLines(id)).toEqual([
      { account: "1600", debit: 0, credit: 11_300 },
      { account: "4635", debit: 11_300, credit: 0 },
    ]);
  });
});
