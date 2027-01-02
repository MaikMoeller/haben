import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DauerbelegInput } from "./dauerbelege.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * „Als Dauerbeleg anlegen“ an einer gewöhnlichen Rechnung (#4479): Das Formular kommt aus den gespeicherten Angaben, Intervall
 * und erster Termin aus dem Leistungszeitraum. Die Rechnung selbst bleibt buchbar.
 */

describe.skipIf(!testDatabaseUrl)("Dauerbeleg aus einer Rechnung (Postgres, #4479)", () => {
  let sql: postgres.Sql;
  let modul: typeof import("./vorlage-aus-beleg.ts");
  let rechnungsmodul: typeof import("./vorlage-aus-rechnung.ts");
  let vorlagegrundlage: typeof import("./vorlagegrundlage.ts");
  let storage: typeof import("../../storage.ts");
  const HEUTE = "2026-12-31";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    modul = await import("./vorlage-aus-beleg.ts");
    rechnungsmodul = await import("./vorlage-aus-rechnung.ts");
    vorlagegrundlage = await import("./vorlagegrundlage.ts");
    storage = await import("../../storage.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate document_cancellations, document_splits, documents, recurring_documents, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, rechtsform)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'ist', 'SKR03', 'einzelunternehmen')`;
  });

  interface Optionen {
    status?: "neu" | "gebucht";
    von?: string | null;
    bis?: string | null;
    vertragsnummer?: string | string[];
    hinweis?: boolean;
    /** Weitere Merkmale der Auslesung, etwa eine erkannte Ausgangsrechnung */
    auslesung?: Record<string, unknown>;
    auslesungStatus?: "fertig" | "wartet" | "laeuft" | "fehler";
    reverseCharge?: string | null;
    net?: number;
    tax?: number;
    currency?: string;
  }

  /** Beitragsrechnung aus dem Issue: 01.11.2026 bis 01.11.2027 über 1.190,00 € */
  async function rechnung(o: Optionen = {}) {
    const bytes = new TextEncoder().encode(`%PDF-1.4\n% Rechnung ${++seq}\n%%EOF\n`);
    const sha256 = await storage.storeFile(bytes);
    const net = o.net ?? 119_000;
    const tax = o.tax ?? 0;
    const extraction = { vertragsnummer: o.vertragsnummer ?? ["VS-4711 / 08"], abschlagszahlung: o.hinweis ?? false, rechnungsnummer: "R-1", ...o.auslesung };
    const [doc] = await sql<{ id: string }[]>`
      insert into documents (sha256, filename, mime_type, size, status, extracted_by, extraction_status, extraction, supplier_name, currency,
        invoice_number, document_date, service_from, service_to, net, tax, gross, payment, reverse_charge)
      values (${sha256}, 'beitrag.pdf', 'application/pdf', ${bytes.byteLength}, 'neu', 'ki', ${o.auslesungStatus ?? "fertig"}::extraction_status, ${JSON.stringify(extraction)}::jsonb, 'Beispiel Versicherung AG',
        ${o.currency ?? "EUR"}, 'R-1', '2026-10-15', ${o.von === undefined ? "2026-11-01" : o.von}, ${o.bis === undefined ? "2027-11-01" : o.bis},
        ${net}, ${tax}, ${net + tax}, 'bank', ${o.reverseCharge ?? null})
      returning id`;
    await sql`insert into document_splits (document_id, position, category, tax_rate, net, tax, description)
      values (${doc!.id}, 1, 'versicherung', ${tax === 0 ? 0 : 1900}, ${net}, ${tax}, 'Haftpflicht')`;
    if (o.status === "gebucht") await sql`update documents set status = 'gebucht', locked_at = now() where id = ${doc!.id}`;
    return { id: doc!.id, sha256 };
  }

  it.each(["neu", "gebucht"] as const)("füllt das Formular aus der Beitragsrechnung (%s)", async (status) => {
    const { id } = await rechnung({ status });
    const vorlage = await modul.vorlageAusBeleg(id, HEUTE);
    expect(vorlage).toMatchObject({ belegId: id, art: "rechnung", hinweis: null, datei: { name: "beitrag.pdf" } });
    expect(vorlage!.initial).toEqual({
      name: "Beispiel Versicherung AG",
      supplierName: "Beispiel Versicherung AG",
      supplierUstId: "",
      supplierContactId: null,
      reference: "VS-4711 / 08",
      payment: "bank",
      amounts: [{ taxRate: 0, net: 119_000, tax: 0, category: "versicherung", ownAccountId: null, description: "Haftpflicht" }],
      taxShown: false,
      kleinbetrag: false,
      note: "",
      recurrence: "P1Y",
      nextDate: "2027-11-01",
      anchorDay: 1,
      startDate: null,
      endDate: null,
      dueDays: 0,
      laufzeit: { minTermEnd: null, renewalMonths: null, noticePeriod: null },
    });
  });

  it("nimmt bei einem vergangenen Zeitraum den ersten Termin ab heute", async () => {
    const { id } = await rechnung({ von: "2024-03-31", bis: "2024-04-30" });
    expect((await modul.vorlageAusBeleg(id, "2027-02-10"))!.initial).toMatchObject({ recurrence: "P1M", nextDate: "2027-02-28", anchorDay: 31 });
  });

  it.each([
    ["ohne Zeitraum", { von: null, bis: null }],
    ["zwei Wochen", { von: "2026-12-01", bis: "2026-12-14" }],
  ])("lässt das Intervall zu wählen: %s", async (_name, zeitraum) => {
    const { id } = await rechnung(zeitraum);
    expect((await modul.vorlageAusBeleg(id, HEUTE))!.initial).toMatchObject({ recurrence: "", nextDate: "2027-01-01", anchorDay: 1 });
  });

  it.each<[string, string | string[], string]>([
    ["mehrere Nummern", ["VS-4711", "K-100"], ""],
    ["dieselbe Nummer zweimal", ["VS-4711", "VS 4711"], "VS-4711"],
    ["ältere Auslesung mit einer Zeichenkette", " VS-4711 ", "VS-4711"],
    ["keine", [], ""],
  ])("Vertragsnummer: %s", async (_name, vertragsnummer, erwartet) => {
    const { id } = await rechnung({ vertragsnummer });
    expect((await modul.vorlageAusBeleg(id, HEUTE))!.initial.reference).toBe(erwartet);
  });

  it("übernimmt Vorsteuer und nennt sie, wenn ein Dauerbeleg sie nicht trägt", async () => {
    const inland = await rechnung({ net: 10_000, tax: 1_900 });
    expect(await modul.vorlageAusBeleg(inland.id, HEUTE)).toMatchObject({
      hinweis: expect.stringMatching(/^Prüfe die Vorsteuer: Zu den späteren Terminen/),
      initial: { taxShown: true, amounts: [{ net: 10_000, tax: 1_900 }] },
    });
    const ausland = await rechnung({ net: 10_000, tax: 1_900, currency: "CHF" });
    const vorlage = await modul.vorlageAusBeleg(ausland.id, HEUTE);
    expect(vorlage).toMatchObject({ initial: { taxShown: false, amounts: [{ taxRate: 0, net: 11_900, tax: 0 }] } });
    expect(vorlage!.hinweis).toMatch(/^Die Umsatzsteuer der Rechnung ist nicht übernommen/);
  });

  it("rät Kleinunternehmern nicht, die Vorsteuer zu prüfen: Sie ziehen keine ab", async () => {
    await sql`update company set kleinunternehmer = true`;
    const { id } = await rechnung({ net: 10_000, tax: 1_900 });
    expect(await modul.vorlageAusBeleg(id, HEUTE)).toMatchObject({ hinweis: null, initial: { taxShown: true } });
  });

  it("legt den Dauerbeleg mit der Datei der Rechnung an, ohne sie zu sperren oder ein zweites Formular anzubieten", async () => {
    const { id, sha256 } = await rechnung();
    const { initial } = (await modul.vorlageAusBeleg(id, HEUTE))!;
    const dauerbeleg = await modul.createDauerbelegAusBeleg("test-user", id, { ...initial, recurrence: "P1Y" } as DauerbelegInput);
    const [gespeichert] = await sql`select sha256, recurrence, next_date::text, reference from recurring_documents where id = ${dauerbeleg.id}`;
    expect(gespeichert).toEqual({ sha256, recurrence: "P1Y", next_date: "2027-11-01", reference: "VS-4711 / 08" });
    expect(await vorlagegrundlage.detailVorlage(id, { status: "neu", abgelegtAm: null }, null)).toMatchObject({
      inVorlage: false,
      vorlagen: [{ id: dauerbeleg.id, name: "Beispiel Versicherung AG" }],
    });
    expect(await modul.vorlageAusBeleg(id, HEUTE)).toBeNull();
  });

  it("nicht bei § 13b, Gutschrift, stornierter und selbst ausgestellter Rechnung", async () => {
    const belege = [await rechnung({ reverseCharge: "eu" }), await rechnung({ net: -10_000 })];
    const storniert = await rechnung({ status: "gebucht" });
    const { withActor } = await import("../../db/actor.ts");
    const ledger = await import("../buchhaltung/index.ts");
    const buchung = await withActor("test-user", async (tx) =>
      ledger.post(tx, await ledger.openBooks(tx), {
        date: "2026-12-31",
        description: "Storno",
        sourceType: "document",
        sourceId: storniert.id,
        lines: [
          { account: "1600", debit: 119_000, credit: 0, taxCode: null },
          { account: "4360", debit: 0, credit: 119_000, taxCode: null },
        ],
      }),
    );
    await sql`insert into document_cancellations (document_id, date, journal_entry_id) values (${storniert.id}, '2026-12-31', ${buchung})`;
    const gutschrift = await rechnung();
    await sql`insert into self_billings (number, number_year, number_counter, document_id, document) values ('GS-1', 2026, 1, ${gutschrift.id}, '{}'::jsonb)`;
    for (const { id } of [...belege, storniert, gutschrift]) {
      expect(await modul.vorlageAusBeleg(id, HEUTE)).toBeNull();
      await expect(modul.dateiAusBeleg(id)).rejects.toThrow("Aus diesem Beleg lässt sich keine Vorlage anlegen.");
    }
  });

  it.each([
    ["eigene Ausgangsrechnung", { eigeneRechnung: { sicher: true } }],
    ["erhaltene Gutschrift mit positivem Betrag", { gutschrift: { sicher: true } }],
  ])("nicht bei erkannter %s", async (_name, auslesung) => {
    const { id } = await rechnung({ auslesung });
    expect(await modul.vorlageAusBeleg(id, HEUTE)).toBeNull();
    expect((await vorlagegrundlage.detailVorlage(id, { status: "neu", abgelegtAm: null }, null)).keineRechnung).toBe(true);
  });

  it.each(["wartet", "laeuft", "fehler"] as const)(
    "macht aus einem Abschlagsplan keine Rechnung, solange die Neuauslesung „%s“ meldet",
    async (auslesungStatus) => {
      const { id } = await rechnung({ hinweis: true, auslesungStatus });
      expect(await modul.vorlageAusBeleg(id, HEUTE)).toBeNull();
      // Eine gewöhnliche Rechnung bleibt es
      const { id: gewoehnlich } = await rechnung({ auslesungStatus });
      expect(await modul.vorlageAusBeleg(gewoehnlich, HEUTE)).toMatchObject({ art: "rechnung" });
    },
  );

  it("übernimmt den Privatanteil an seiner Position, auch den Prozentsatz eines Altbelegs, und lässt sich speichern", async () => {
    const { id } = await rechnung({ net: 5_000, tax: 950 });
    await sql`insert into document_splits (document_id, position, category, tax_rate, net, tax, parent_id)
      select ${id}, 2, 'privatentnahme', 1900, 5000, 950, s.id from document_splits s where s.document_id = ${id}`;
    const { initial } = (await modul.vorlageAusBeleg(id, HEUTE))!;
    expect(initial.amounts).toMatchObject([
      { category: "versicherung", net: 5_000, tax: 950 },
      { category: "privatentnahme", net: 5_000, tax: 950, parentKey: initial.amounts[0]!.key },
    ]);
    const { id: vorlageId } = await modul.createDauerbelegAusBeleg("test-user", id, { ...initial, recurrence: "P1Y" } as DauerbelegInput);
    const [gespeichert] = await sql`select jsonb_array_length(amounts) as zeilen from recurring_documents where id = ${vorlageId}`;
    expect(gespeichert).toEqual({ zeilen: 2 });

    const alt = await rechnung({ net: 10_000, tax: 1_900 });
    await sql`delete from document_splits where document_id = ${alt.id}`;
    await sql.begin(async (tx) => {
      // Neue Belege nehmen den Prozentsatz nicht mehr an
      await tx`set local session_replication_role = replica`;
      await tx`insert into document_amounts (document_id, tax_rate, net, tax) values (${alt.id}, 1900, 10000, 1900)`;
      await tx`update documents set status = 'gebucht', locked_at = now(), category = 'telefon', private_share = 50 where id = ${alt.id}`;
    });
    expect((await modul.vorlageAusBeleg(alt.id, HEUTE))!.initial.amounts).toMatchObject([
      { category: "telefon", net: 5_000, tax: 950 },
      { category: "privatentnahme", net: 5_000, tax: 950, parentKey: expect.any(String) },
    ]);
  });

  it("bleibt bei einem angekündigten Abschlag bei der Vorlagegrundlage (#3298)", async () => {
    const { id } = await rechnung({ hinweis: true });
    expect(await modul.vorlageAusBeleg(id, HEUTE)).toMatchObject({
      art: "vorlagegrundlage",
      initial: { name: "Abschlag Beispiel Versicherung AG", recurrence: "P1M" },
    });
  });

  const zeile = (felder: Partial<Parameters<typeof rechnungsmodul.positionenDerRechnung>[0][number]> = {}) => ({
    taxRate: 1900,
    net: 10_000,
    tax: 1_900,
    category: "software",
    ownAccountId: null,
    description: "Lizenz",
    ...felder,
  });

  describe("Positionen aus der Rechnung (#4479)", () => {
    it("fasst Zeilen mit gleichem Satz und gleicher Kategorie zusammen, auch ihre Beschreibungen", () => {
      const positionen = rechnungsmodul.positionenDerRechnung(
        [zeile(), zeile({ net: 5_000, tax: 950, description: "Support" }), zeile({ category: "telefon" })],
        29_750,
        true,
      );
      expect(positionen).toEqual([
        { taxRate: 1900, net: 15_000, tax: 2_850, category: "software", ownAccountId: null, description: "Lizenz, Support" },
        { taxRate: 1900, net: 10_000, tax: 1_900, category: "telefon", ownAccountId: null, description: "Lizenz" },
      ]);
    });

    it("führt den Privatanteil zusammengefasster Positionen in einer Zeile, einen ohne Position für sich", () => {
      const privat = { category: "privatentnahme", net: 2_000, tax: 380, description: "" };
      const [software, anteil, ohnePosition] = rechnungsmodul.positionenDerRechnung(
        [zeile(), zeile({ ...privat, parentId: 1 }), zeile({ net: 5_000, tax: 950 }), zeile({ ...privat, parentId: 3 }), zeile({ ...privat, parentId: null })],
        24_990,
        true,
      );
      expect(software).toMatchObject({ category: "software", net: 15_000, tax: 2_850, key: expect.any(String) });
      expect(anteil).toMatchObject({ category: "privatentnahme", net: 4_000, tax: 760, parentKey: software!.key });
      expect(ohnePosition).toMatchObject({ category: "privatentnahme", net: 2_000, tax: 380 });
      expect(ohnePosition).not.toHaveProperty("parentKey");
    });

    it("behält die Fläche eines Privatanteils nur an einer einzelnen Position", () => {
      const allocation = { kind: "area" as const, business: 80_000, total: 100_000 };
      const privat = { category: "privatentnahme", net: 2_000, tax: 380, allocation };
      const einzeln = rechnungsmodul.positionenDerRechnung([zeile(), zeile({ ...privat, parentId: 1 })], 14_280, true);
      expect(einzeln[1]).toMatchObject({ allocation });
      const zwei = rechnungsmodul.positionenDerRechnung([zeile(), zeile({ ...privat, parentId: 1 }), zeile()], 26_180, true);
      expect(zwei[1]).not.toHaveProperty("allocation");
    });

    it("lässt eine fehlende oder für Dauerbelege unzulässige Kategorie zu wählen und behält den Betrag", () => {
      expect(rechnungsmodul.positionenDerRechnung([zeile({ category: null })], 11_900, true)).toMatchObject([
        { taxRate: 1900, net: 10_000, tax: 1_900, category: "" },
      ]);
      expect(rechnungsmodul.positionenDerRechnung([zeile({ category: "anlage" })], 11_900, true)).toMatchObject([{ net: 10_000, category: "" }]);
    });

    it.each([
      ["anderer Steuersatz", [zeile({ taxRate: 2000, tax: 2_000 })], 12_000, true],
      ["ein Abzug", [zeile(), zeile({ net: -1_000, tax: -190 })], 10_710, true],
      ["Fremdwährung", [zeile()], 10_500, false],
    ])("nimmt den Bruttobetrag ohne Umsatzsteuer: %s", (_name, zeilen, brutto, inEuro) => {
      expect(rechnungsmodul.positionenDerRechnung(zeilen, brutto, inEuro)).toEqual([
        { taxRate: 0, net: brutto, tax: 0, category: "software", ownAccountId: null },
      ]);
    });
  });
});
