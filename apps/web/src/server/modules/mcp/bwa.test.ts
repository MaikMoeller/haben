import { bwaZeileLeer, type Kontenrahmen, type Vergleich, type Versteuerung } from "@haben/core";
import { defaultParseSearch } from "@tanstack/react-router";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { auswahl, bwaSuche } from "../../../lib/bwa-auswahl.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

/*
 * Werkzeug bwa (#1517): dieselben Zahlen wie die Seite Auswertungen › BWA. Verglichen wird mit dem Bericht, den die Seite
 * unter dem gelieferten Link lädt, dazu von Hand gerechnete Beträge. Alle Daten sind erfunden.
 */

const HEUTE = "2026-12-23";

interface Zeile {
  zeile: string;
  bezeichnung: string;
  betrag: number;
  kumuliert: number;
  vergleich: number | null;
  vergleichKumuliert: number | null;
  abweichung: { betrag: number; prozent: number | null } | null;
  anteil: number | null;
  zumPlan?: string | null;
  nochOffenImJahr?: number | null;
}
interface Antwort {
  form: "43" | "01";
  titel: string;
  zeitraum: { von: string; bis: string; bezeichnung: string };
  kumuliert: { von: string; bis: string };
  vergleich: { von: string; bis: string; bezeichnung: string } | null;
  vergleichKumuliert: { von: string; bis: string } | null;
  zeilen: Zeile[];
  kennzahlen: { bezeichnung: string; wert: number | null; kumuliert: number | null; vergleich: number | null; vergleichKumuliert: number | null }[];
  hinweise: string[];
  unvollstaendig: { hinweis: string; art: string; link: string }[];
  warum?: {
    betrag: number;
    vergleich: number;
    abweichung: number;
    unveraendert: number;
    teile: { name: string; art: string; betrag: number; vergleich: number; differenz: number; anzahl: number; anzahlVergleich: number }[];
    uebrige: { anzahl: number; differenz: number } | null;
  } | null;
  warumHinweis?: string;
  planHerkunft?: { herkunft: string; bezeichnung: string; betrag: number }[];
  link: string;
}

describe.skipIf(!testDatabaseUrl)("MCP: BWA (Postgres, #1517)", () => {
  let sql: postgres.Sql;
  let mcp: typeof import("./index.ts");
  let server: typeof import("./server.ts");
  let tools: typeof import("./tools.ts");
  let auswertungen: typeof import("../auswertungen/index.ts");
  let bank: typeof import("../bank/index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let documents: typeof import("../belege/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  const actor = "test-user";
  let docSeq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber')`;
    mcp = await import("./index.ts");
    server = await import("./server.ts");
    tools = await import("./tools.ts");
    auswertungen = await import("../auswertungen/index.ts");
    bank = await import("../bank/index.ts");
    invoices = await import("../rechnungen/index.ts");
    documents = await import("../belege/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(() => server.resetRateLimitForTests());

  async function firma(rechtsform: "einzelunternehmen" | "gmbh", kontenrahmen: Kontenrahmen, versteuerung: Versteuerung, beginn = 1) {
    await leeren(
      sql,
    )`truncate business_plan_values, business_plans, mcp_calls, mcp_tokens, own_accounts, document_settlements, asset_depreciations, assets, pauschalen, allocations, bank_transactions,
      bank_imports, bank_accounts, cash_entries, write_offs, journal_lines, journal_entries, document_splits, document_amounts, documents, invoice_lines,
      invoices, invoice_number_counters, contact_versions, contacts, accounting_transitions, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen, rechtsform,
        wirtschaftsjahr_beginn)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, ${rechtsform}, ${beginn})`;
  }

  const kontakt = async (name: string) =>
    (
      await stammdaten.createContact(actor, {
        kundennummer: "",
        name,
        strasse: "Hafenstraße 5",
        plz: "20457",
        ort: "Hamburg",
        land: "DE",
        email: "",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
        isCustomer: true,
        isSupplier: true,
      })
    ).id;

  async function rechnung(contactId: string, issueDate: string, net: number) {
    const draft = await invoices.createDraft(actor, {
      contactId,
      issueDate,
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Leistung", quantity: 1000, unit: "Psch." as const, unitPrice: net, taxRate: 1900 }],
    });
    return invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
  }

  /** Zahlungseingänge auf dem Girokonto, je Rechnung ganz zugeordnet */
  async function bezahlt(zahlungen: { datum: string; brutto: number; rechnung: { id: string } }[]) {
    const [konto] = await sql`insert into bank_accounts (name, iban, purpose) values ('Girokonto', 'DE12120300001234567890', 'geschaeft') returning id`;
    const [imp] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto!.id}, 'auszug.csv', 'sha-bwa', 'csv', ${zahlungen.length}, 0) returning id`;
    for (const [i, z] of zahlungen.entries()) {
      const [t] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
        values (${konto!.id}, ${imp!.id}, ${z.datum}, ${z.brutto}, 'Nordwerk', 'Zahlung', ${`bwa-${i}`}) returning id`;
      await bank.allocate(actor, { kind: "invoice", transactionId: t!.id, invoiceId: z.rechnung.id, amount: z.brutto });
    }
  }

  /** Beleg über EDV-Wartung (Zeile Instandhaltung), privat bezahlt: Abfluss am Belegdatum */
  async function beleg(date: string, net: number, supplierName: string, supplierContactId: string | null = null, category: "edv" | "telefon" = "edv") {
    docSeq++;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, docSeq % 256, Math.floor(docSeq / 256), 15]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `b${docSeq}.jpg` });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName,
        supplierContactId,
        supplierUstId: "",
        invoiceNumber: `B${docSeq}`,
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

  /** Oktober 2025, September und Oktober 2026 mit Umsatz und Kosten */
  async function vorgaenge() {
    const kunde = await kontakt("Nordwerk Software GmbH");
    const cloudwerk = await kontakt("Cloudwerk GmbH");
    const altanbieter = await kontakt("Altanbieter KG");
    const r1 = await rechnung(kunde, "2025-10-01", 100_000);
    const r2 = await rechnung(kunde, "2026-09-01", 50_000);
    const r3 = await rechnung(kunde, "2026-10-01", 200_000);
    await bezahlt([
      { datum: "2025-10-10", brutto: 119_000, rechnung: r1 },
      { datum: "2026-09-10", brutto: 59_500, rechnung: r2 },
      { datum: "2026-10-12", brutto: 238_000, rechnung: r3 },
    ]);
    await beleg("2025-10-04", 45_000, "Altanbieter KG", altanbieter);
    await beleg("2026-10-05", 30_000, "Cloudwerk GmbH", cloudwerk);
    await beleg("2026-10-06", 10_000, "Rechenzentrum Süd");
  }

  /** Plan 2026: je Monat 1.500 € Erlöse und 300 € Wartung aus einem Dauerbeleg */
  async function plan() {
    const [p] = await sql`insert into business_plans (fiscal_year, period_from, period_to, basis_from, basis_to, distribution, adjustment, adjustments)
      values (2026, '2026-01-01', '2026-12-31', '2025-01-01', '2025-12-31', 'gleichmaessig', 0, '{}') returning id`;
    for (const [art, herkunft, name, betrag] of [
      ["erloese", "vorjahr", "", 150_000],
      ["instandhaltung", "dauerbeleg", "Wartungsvertrag", 30_000],
    ] as const)
      await sql`insert into business_plan_values (plan_id, cost_type, source, label, amounts)
        values (${p!.id}, ${art}, ${herkunft}, ${name}, to_jsonb(array_fill(${betrag}::bigint, array[12])))`;
  }

  const bwa = (args: Record<string, unknown>) =>
    tools.MCP_TOOLS.find((t) => t.name === "bwa")!.run({ vergleich: "vorjahr", ...args } as never, { today: HEUTE }) as Promise<Antwort>;
  const zeile = (a: Antwort, key: string) => a.zeilen.find((z) => z.zeile === key)!;
  const cent = (betrag: number | null) => (betrag === null ? null : Math.round(betrag * 100));

  /** Der Bericht, den die Seite unter dem Link lädt: Adresse lesen und auswählen wie die Route auswertungen_.bwa.tsx */
  async function wieDieSeite(link: string) {
    const url = new URL(link);
    expect(url.pathname).toBe("/auswertungen/bwa");
    const { wirtschaftsjahrBeginn } = await stammdaten.loadCompany();
    const { zeitraum, vergleich } = auswahl(bwaSuche.parse(defaultParseSearch(url.search)), wirtschaftsjahrBeginn);
    return auswertungen.bwaBericht(zeitraum, vergleich);
  }

  /** Jede Zahl der Antwort steht so auf der Seite, und keine Zeile der Seite fehlt */
  async function gleichDerSeite(antwort: Antwort) {
    const seite = await wieDieSeite(antwort.link);
    expect(antwort.form).toBe(seite.kapitalgesellschaft ? "01" : "43");
    expect(antwort.zeitraum).toMatchObject(seite.zeitraum);
    expect(antwort.kumuliert).toMatchObject(seite.kumuliert);
    if (seite.vergleich) expect(antwort.vergleich).toMatchObject(seite.vergleich);
    else expect(antwort.vergleich).toBeNull();
    expect(
      antwort.zeilen.map((z) => [
        z.zeile,
        z.bezeichnung,
        cent(z.betrag),
        cent(z.kumuliert),
        cent(z.vergleich),
        cent(z.vergleichKumuliert),
        z.abweichung && [cent(z.abweichung.betrag), cent(z.abweichung.prozent)],
        cent(z.anteil),
      ]),
    ).toEqual(
      seite.zeilen
        .filter((z) => !bwaZeileLeer(z))
        .map((z) => [
          z.key,
          z.label,
          z.betrag,
          z.kumuliert,
          z.vergleich,
          z.vergleichKumuliert,
          z.abweichung && [z.abweichung.betrag, z.abweichung.prozent],
          z.anteil,
        ]),
    );
    expect(antwort.kennzahlen.map((k) => [k.bezeichnung, cent(k.wert), cent(k.kumuliert), cent(k.vergleich)])).toEqual(
      seite.kennzahlen.zeitraum.map((k, i) => [k.label, k.wert, seite.kennzahlen.kumuliert[i]!.wert, seite.kennzahlen.vergleich?.[i]?.wert ?? null]),
    );
    return seite;
  }

  const ZEITRAEUME = [
    ["2026-10", { von: "2026-10-01", bis: "2026-10-31" }],
    ["2026-Q3", { von: "2026-07-01", bis: "2026-09-30" }],
    ["2026", { von: "2026-01-01", bis: "2026-12-31" }],
  ] as const;
  const VERGLEICHE: Vergleich[] = ["vorjahr", "vorperiode", "plan", "keiner"];

  describe("Form 43, Einzelunternehmen (SKR03, Ist)", () => {
    beforeAll(async () => {
      await firma("einzelunternehmen", "SKR03", "ist");
      await vorgaenge();
      await plan();
    }, 60_000);

    it("mit dem Plan: netto gegen netto, Richtung, noch offen und Herkunft, von Hand gerechnet", async () => {
      const a = await bwa({ zeitraum: "2026-10", vergleich: "plan", zeile: "instandhaltung" });
      expect(a).toMatchObject({ vergleich: { von: "2026-10-01", bezeichnung: "Plan Oktober 2026" }, hinweise: [], warum: null });
      expect(zeile(a, "erloese")).toMatchObject({
        ...{ betrag: 2000, vergleich: 1500, abweichung: { betrag: 500, prozent: 33.33 }, zumPlan: "Über Plan" },
        ...{ kumuliert: 2500, vergleichKumuliert: 15_000, nochOffenImJahr: 15_500 },
      });
      expect(zeile(a, "instandhaltung")).toMatchObject({ betrag: 400, vergleich: 300, zumPlan: "Über Plan" });
      expect(zeile(a, "ergebnisOhneUst")).toMatchObject({ bezeichnung: "Ergebnis ohne Umsatzsteuer", betrag: 1600, vergleich: 1200 });
      // Die Bewertung des Ergebnisses steht nicht mehr als Text im Werkzeug, nur das Richtungswort.
      for (const z of a.zeilen) expect(z).not.toHaveProperty("bewertung");
      expect(zeile(a, "umsatzsteuer")).toMatchObject({ betrag: 380, vergleich: null, abweichung: null, zumPlan: null, nochOffenImJahr: null });
      expect(a.planHerkunft).toEqual([{ herkunft: "Dauerbelege", bezeichnung: "Wartungsvertrag", betrag: 300 }]);
    });

    it("erklaerung sagt mit Plan, wann über Plan besser ist; ohne Plan für das Jahr und mit dem Vorjahr nicht", async () => {
      const regel = /Form 43.*Über Plan ist bei Erlösen, Erträgen und Ergebnissen besser, bei Kosten.* schlechter; unter Plan ist es umgekehrt\./;
      expect(await bwa({ zeitraum: "2026-10", vergleich: "plan" })).toMatchObject({ erklaerung: expect.stringMatching(regel) });
      for (const args of [{ zeitraum: "2025-10", vergleich: "plan" }, { zeitraum: "2026-10" }])
        expect(await bwa(args)).toMatchObject({ erklaerung: expect.not.stringContaining("Über Plan") });
    });

    it("mit ausdrücklich geplanter 0: die manuelle Herkunft bleibt in planHerkunft sichtbar", async () => {
      const [p] = await sql`select id from business_plans where fiscal_year = 2026`;
      await sql`insert into business_plan_values (plan_id, cost_type, source, label, amounts)
        values (${p!.id}, 'raum', 'hand', 'Nullplan', to_jsonb(array_fill(0::bigint, array[12])))`;
      try {
        const a = await bwa({ zeitraum: "2026-10", vergleich: "plan", zeile: "raum" });
        expect(a.planHerkunft).toEqual([{ herkunft: "Von Hand", bezeichnung: "Nullplan", betrag: 0 }]);
      } finally {
        await sql`delete from business_plan_values where plan_id = ${p!.id} and cost_type = 'raum'`;
      }
    });

    it("mit dem Plan und einer Zeile der Form 01: eindeutiger Form-43-Hinweis statt Planherkunft und Zeilink", async () => {
      const a = await bwa({ zeitraum: "2026-10", vergleich: "plan", zeile: "umsatzerloese" });
      expect(a).toMatchObject({ warum: null, warumHinweis: expect.stringMatching(/^Die Zeile „umsatzerloese“ gibt es in Form 43 nicht/) });
      expect(a).not.toHaveProperty("planHerkunft");
      expect(a.link).not.toContain("zeile=");
    });

    it("ohne Plan für das Jahr: der Grund als Hinweis, keine Planwerte", async () => {
      const a = await bwa({ zeitraum: "2025-10", vergleich: "plan" });
      expect(a).toMatchObject({ vergleich: null, hinweise: [expect.stringMatching(/Für 2025 gibt es noch keinen Plan/)] });
      expect(zeile(a, "erloese")).not.toHaveProperty("zumPlan");
    });

    it("Oktober 2026 mit dem Vorjahr: von Hand gerechnete Zahlen, Form und Bezeichnungen", async () => {
      const a = await bwa({ zeitraum: "2026-10" });
      expect(a).toMatchObject({
        form: "43",
        zeitraum: { von: "2026-10-01", bis: "2026-10-31", bezeichnung: "Oktober 2026" },
        kumuliert: { von: "2026-01-01", bis: "2026-10-31" },
        vergleich: { von: "2025-10-01", bis: "2025-10-31", bezeichnung: "Oktober 2025" },
        link: "http://localhost:3000/auswertungen/bwa?jahr=2026&zeitraum=m10&vergleich=vorjahr",
      });
      expect(zeile(a, "erloese")).toMatchObject({
        bezeichnung: "Erlöse aus betrieblicher Tätigkeit",
        betrag: 2000,
        kumuliert: 2500,
        vergleich: 1000,
        vergleichKumuliert: 1000,
        abweichung: { betrag: 1000, prozent: 100 },
        anteil: 100,
      });
      expect(zeile(a, "umsatzsteuer")).toMatchObject({ betrag: 380, vergleich: 190 });
      expect(zeile(a, "instandhaltung")).toMatchObject({ betrag: 400, vergleich: 450 });
      expect(zeile(a, "vorsteuer")).toMatchObject({ betrag: 76, vergleich: 85.5 });
      // 2000 + 380 − 400 − 76 und 1000 + 190 − 450 − 85,50
      expect(zeile(a, "ergebnis")).toMatchObject({ betrag: 1904, vergleich: 654.5, abweichung: { betrag: 1249.5 } });
      // Zeilen ohne Betrag fehlen wie auf der Seite
      expect(a.zeilen.some((z) => z.zeile === "raum")).toBe(false);
      expect(a).not.toHaveProperty("warum");
    });

    for (const [zeitraum, tage] of ZEITRAEUME)
      for (const vergleich of VERGLEICHE)
        it(`${zeitraum}, Vergleich ${vergleich}: gleich der Seite unter dem Link`, async () => {
          const a = await bwa({ zeitraum, vergleich });
          expect(a.zeitraum).toMatchObject(tage);
          expect((await gleichDerSeite(a)).kapitalgesellschaft).toBe(false);
        });

    it("mit zeile: die Abweichung nach Kontakt; Teile und Rest ergeben genau die Abweichung der Zeile", async () => {
      const a = await bwa({ zeitraum: "2026-10", zeile: "instandhaltung" });
      expect(a.warum).toMatchObject({
        betrag: 400,
        vergleich: 450,
        abweichung: -50,
        teile: [
          { name: "Altanbieter KG", art: "weggefallen", differenz: -450, anzahl: 0, anzahlVergleich: 1 },
          { name: "Cloudwerk GmbH", art: "neu", differenz: 300, anzahl: 1, anzahlVergleich: 0 },
          { name: "Rechenzentrum Süd", art: "neu", differenz: 100, anzahl: 1, anzahlVergleich: 0 },
        ],
        uebrige: null,
      });
      expect(a.warum!.teile.reduce((s, t) => s + t.differenz, 0)).toBe(zeile(a, "instandhaltung").abweichung!.betrag);
      expect(a.link).toBe("http://localhost:3000/auswertungen/bwa?jahr=2026&zeitraum=m10&vergleich=vorjahr&zeile=instandhaltung");
      await gleichDerSeite(a);
    });

    it("mit zeile: über fünf Kontakte steht der Rest zusammengefasst", async () => {
      for (const n of [1, 2, 3, 4, 5, 6]) await beleg("2024-05-02", n * 1_000, `Lieferant ${n}`);
      const { warum } = await bwa({ zeitraum: "2024-05", zeile: "instandhaltung" });
      expect(warum!.teile).toHaveLength(5);
      expect(warum!.uebrige).toEqual({ anzahl: 1, differenz: 10 });
      expect(warum!.abweichung).toBe(210);
    });

    it("mit zeile, aber ohne Vergleich oder mit einer Zeile der Form 01: ein Hinweis statt der Zerlegung", async () => {
      expect(await bwa({ zeitraum: "2026-10", zeile: "erloese", vergleich: "keiner" })).toMatchObject({
        warum: null,
        warumHinweis: expect.stringMatching(/Vergleich/),
      });
      const fremd = await bwa({ zeitraum: "2026-10", zeile: "umsatzerloese" });
      expect(fremd).toMatchObject({ warum: null, warumHinweis: expect.stringMatching(/Form 43/) });
      expect(fremd.link).not.toContain("zeile=");
    });

    it("mit zeile und Vorperiode: zerlegt gegen den Vormonat, nicht gegen das Vorjahr", async () => {
      const a = await bwa({ zeitraum: "2026-10", vergleich: "vorperiode", zeile: "instandhaltung" });
      // Im September 2026 gab es keine Kosten; gegen das Vorjahr wären es 400 − 450 = −50
      expect(a.warum).toMatchObject({ betrag: 400, vergleich: 0, abweichung: 400 });
      expect(a.warum!.abweichung).toBe(zeile(a, "instandhaltung").abweichung!.betrag);
    });

    it("mit zeile: Betrag und Vergleich je Kontakt, unveränderte nur gezählt", async () => {
      await beleg("2022-05-02", 5_000, "Teurer GmbH");
      await beleg("2023-05-02", 8_000, "Teurer GmbH");
      await beleg("2022-05-03", 10_000, "Gleichbleibend KG");
      await beleg("2023-05-03", 10_000, "Gleichbleibend KG");
      const { warum } = await bwa({ zeitraum: "2023-05", zeile: "instandhaltung" });
      expect(warum).toMatchObject({ betrag: 180, vergleich: 150, unveraendert: 1 });
      expect(warum!.teile).toEqual([{ name: "Teurer GmbH", art: "gestiegen", betrag: 80, vergleich: 50, differenz: 30, anzahl: 1, anzahlVergleich: 1 }]);
    });

    it("nennt Titel, kumulierten Vergleich und Kennzahlen aller vier Spalten, von Hand gerechnet", async () => {
      const a = await bwa({ zeitraum: "2026-10" });
      expect(a).toMatchObject({ titel: "Einnahmen-Ausgaben-BWA", vergleichKumuliert: { von: "2025-01-01", bis: "2025-10-31" } });
      // 400 / 2000, 400 / 2500 und zweimal 450 / 1000
      expect(a.kennzahlen.find((k) => k.bezeichnung === "Kostenquote")).toMatchObject({ wert: 20, kumuliert: 16, vergleich: 45, vergleichKumuliert: 45 });
    });

    it("anteil gilt für den Zeitraum, nicht für die kumulierte Spalte", async () => {
      await beleg("2021-03-02", 10_000, "Wartung GmbH");
      await beleg("2021-04-02", 10_000, "Wartung GmbH");
      await beleg("2021-04-03", 30_000, "Netz GmbH", null, "telefon");
      // April 100 von 400, seit Januar 200 von 500
      expect(zeile(await bwa({ zeitraum: "2021-04" }), "instandhaltung")).toMatchObject({ betrag: 100, kumuliert: 200, anteil: 25 });
    });

    it("weist auf anteilige Abschreibungen hin wie die Seite", async () => {
      expect((await bwa({ zeitraum: "2026-10" })).hinweise).toEqual([]);
      const { createAsset } = await import("../buchhaltung/index.ts");
      await createAsset(actor, {
        name: "Kamera",
        kind: "sonstiges",
        method: "linear",
        acquisitionDate: "2014-03-10",
        cost: 240_000,
        usefulLifeMonths: 48,
        openingDate: "2014-03-10",
        openingBookValue: 240_000,
        disposalDate: null,
        note: "",
      });
      expect((await bwa({ zeitraum: "2014-03" })).hinweise).toEqual(["Abschreibungen anteilig aus dem Anlagenverzeichnis; gebucht wird zum Jahresende."]);
    });

    it("nennt, was im Zeitraum noch offen ist, mit Link", async () => {
      docSeq++;
      const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, docSeq, 99]), filename: "offen.jpg" });
      try {
        const a = await bwa({ zeitraum: "2026-10" });
        expect(a.unvollstaendig).toContainEqual({
          hinweis: "1 Beleg im Zeitraum oder ohne Datum noch nicht gebucht; fehlt in den Kosten.",
          art: "warn",
          link: "http://localhost:3000/belege?status=unvollstaendig&von=2026-10-01&bis=2026-10-31",
        });
      } finally {
        await sql`delete from documents where id = ${id}`;
      }
    });

    it("lehnt ungültige Zeiträume, Vergleiche und Zeilen ab", async () => {
      await mcp.setMcpEnabled(actor, true);
      const { token } = await mcp.createMcpToken({ name: "Claude Code", days: 30 }, new Date(), actor);
      const aufruf = async (args: Record<string, unknown>) => {
        const antwort = await rpc(token, "tools/call", { name: "bwa", arguments: args });
        return ((await antwort.json()) as { result: { isError?: boolean; content: { text: string }[] } }).result;
      };
      for (const args of [
        {},
        { zeitraum: "" },
        { zeitraum: "Oktober 2026" },
        { zeitraum: "2026-Q5" },
        { zeitraum: "2026-00" },
        { zeitraum: "2026-13" },
        { zeitraum: "2026-10-01" },
        { zeitraum: "2026-10\n" },
        { zeitraum: "2026-10", vergleich: "vormonat" },
        { zeitraum: "2026-10", zeile: "summeKosten" },
        { zeitraum: "2026-10", zeile: "constructor" },
      ]) {
        const r = await aufruf(args);
        expect(r.isError, JSON.stringify(args)).toBe(true);
        expect(r.content[0]!.text, JSON.stringify(args)).toMatch(/Input validation error/);
      }
      for (const zeitraum of ["0000", "0000-01", "1999", "2101", "2101-01"]) {
        const r = await aufruf({ zeitraum });
        expect(r.isError, zeitraum).toBe(true);
        expect(r.content[0]!.text, zeitraum).toContain(`Zeitraum „${zeitraum}“ ungültig`);
      }
      // Ohne vergleich gilt das Vorjahr, wie auf der Seite
      const ok = await aufruf({ zeitraum: "2026-10" });
      expect(JSON.parse(ok.content[0]!.text)).toMatchObject({ form: "43", vergleich: { von: "2025-10-01" } });
    });

    it("erscheint mit haben:lesen als lesendes Werkzeug; ein Token nur für die REST-API kommt nicht heran", async () => {
      await mcp.setMcpEnabled(actor, true);
      const { token } = await mcp.createMcpToken({ name: "Claude Code", days: 30 }, new Date(), actor);
      const liste = (await (await rpc(token, "tools/list")).json()) as { result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] } };
      expect(liste.result.tools.find((t) => t.name === "bwa")).toMatchObject({ annotations: { readOnlyHint: true } });

      const nurApi = await mcp.createMcpToken({ name: "Automation", days: 30, scopes: ["rechnungen:lesen", "belege:lesen"] }, new Date(), actor);
      expect((await rpc(nurApi.token, "tools/call", { name: "bwa", arguments: { zeitraum: "2026-10" } })).status).toBe(403);
    });
  });

  describe("Form 01, GmbH (SKR04, Soll)", () => {
    beforeAll(async () => {
      await firma("gmbh", "SKR04", "soll");
      await vorgaenge();
      await plan();
    }, 60_000);

    it("mit dem Plan: derselbe Plan in den Zeilen der Form 01", async () => {
      const a = await bwa({ zeitraum: "2026-10", vergleich: "plan", zeile: "umsatzerloese" });
      expect(zeile(a, "umsatzerloese")).toMatchObject({ betrag: 2000, vergleich: 1500, zumPlan: "Über Plan", nochOffenImJahr: 15_500 });
      expect(zeile(a, "vorlaeufigesErgebnis")).toMatchObject({ betrag: 1600, vergleich: 1200 });
      expect(a.planHerkunft).toEqual([{ herkunft: "Bisherige Buchungen 2025", bezeichnung: "", betrag: 1500 }]);
      expect(a).toMatchObject({ erklaerung: expect.stringMatching(/Über Plan ist .* besser.*Verrechnete kalkulatorische Kosten zählen dabei wie Erträge\./) });
    });

    it("Oktober 2026 mit dem Vorjahr: periodengerecht ohne Umsatz- und Vorsteuer, von Hand gerechnet", async () => {
      const a = await bwa({ zeitraum: "2026-10" });
      expect(a).toMatchObject({ form: "01", titel: "Kurzfristige Erfolgsrechnung" });
      expect(zeile(a, "umsatzerloese")).toMatchObject({ betrag: 2000, kumuliert: 2500, vergleich: 1000 });
      expect(zeile(a, "instandhaltung")).toMatchObject({ betrag: 400, vergleich: 450 });
      expect(zeile(a, "vorlaeufigesErgebnis")).toMatchObject({ betrag: 1600, vergleich: 550 });
      expect(a.zeilen.some((z) => z.zeile === "umsatzsteuer")).toBe(false);
    });

    for (const [zeitraum, tage] of ZEITRAEUME)
      for (const vergleich of VERGLEICHE)
        it(`${zeitraum}, Vergleich ${vergleich}: gleich der Seite unter dem Link`, async () => {
          const a = await bwa({ zeitraum, vergleich });
          expect(a.zeitraum).toMatchObject(tage);
          expect((await gleichDerSeite(a)).kapitalgesellschaft).toBe(true);
        });

    it("mit zeile: ein Hinweis statt der Zerlegung; der Link öffnet die Konten der Zeile", async () => {
      const a = await bwa({ zeitraum: "2026-10", zeile: "instandhaltung" });
      expect(a).toMatchObject({ form: "01", warum: null, warumHinweis: expect.stringMatching(/Form 43/) });
      expect(a.link).toContain("&zeile=instandhaltung");
    });
  });

  it("die Links zu Unvollständigem öffnen, was der Hinweis zählt, wie die Knöpfe der Seite", async () => {
    await firma("einzelunternehmen", "SKR03", "ist");
    await bezahlt([]);
    // Das zweite Konto: Ohne konto in der Adresse zeigt die Bank nur das erste, dort steht diese Ausgabe nicht
    const [visa] = await sql`insert into bank_accounts (name, iban, purpose) values ('Visa', 'DE02120300000000202051', 'geschaeft') returning id`;
    const [imp] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${visa!.id}, 'visa.csv', 'sha-visa', 'csv', 1, 0) returning id`;
    await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
      values (${visa!.id}, ${imp!.id}, '2026-11-15', -1000, 'Hotel', 'Reise', 'visa-1')`;
    docSeq++;
    await documents.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, docSeq, 98]), filename: "offen.jpg" });
    const { unvollstaendig } = await bwa({ zeitraum: "2026-11" });
    const zu = (text: string) => unvollstaendig.find((h) => h.hinweis.includes(text))?.link;
    expect.soft(zu("1 Ausgabe im Zeitraum")).toBe("http://localhost:3000/bank?konto=alle");
    expect.soft(zu("vom Konto „Visa“ nur bis 15.11.")).toBe(`http://localhost:3000/bank?konto=${visa!.id}`);
    expect.soft(zu("noch nicht gebucht")).toBe("http://localhost:3000/belege?status=unvollstaendig&von=2026-11-01&bis=2026-11-30");
  });

  it("abweichendes Wirtschaftsjahr ab Oktober: Monat nach dem Kalender, Quartal und Jahr wie die Seite", async () => {
    await firma("gmbh", "SKR03", "soll", 10);
    await vorgaenge();
    const monat = await bwa({ zeitraum: "2025-10" });
    expect(monat).toMatchObject({ zeitraum: { von: "2025-10-01", bis: "2025-10-31" }, kumuliert: { von: "2025-10-01", bis: "2025-10-31" } });
    // Der Oktober 2025 gehört zum Wirtschaftsjahr 2026
    expect(monat.link).toContain("jahr=2026&zeitraum=m10");
    expect(zeile(monat, "umsatzerloese").betrag).toBe(1000);
    await gleichDerSeite(monat);

    const quartal = await bwa({ zeitraum: "2026-Q1" });
    expect(quartal.zeitraum).toMatchObject({ von: "2025-10-01", bis: "2025-12-31" });
    await gleichDerSeite(quartal);

    const jahr = await bwa({ zeitraum: "2026" });
    expect(jahr.zeitraum).toMatchObject({ von: "2025-10-01", bis: "2026-09-30" });
    expect(zeile(jahr, "umsatzerloese").betrag).toBe(1500);
    await gleichDerSeite(jahr);
  }, 60_000);

  it("nach einem Wechsel von der EÜR zur Bilanz: Form 01, der Vergleich mit dem EÜR-Jahr entfällt mit Hinweis", async () => {
    await firma("einzelunternehmen", "SKR03", "soll");
    await sql`insert into year_closings (year) values (2025)`;
    const { bilanzEntwurf, bilanzFestschreiben } = await import("../gewinnermittlung/index.ts");
    const entwurf = await bilanzEntwurf({ year: 2026, kind: "wechsel" }, "2027-03-01");
    await bilanzFestschreiben(actor, { year: 2026, kind: "wechsel", stand: entwurf.stand, balances: [], corrections: [], bestaetigt: true }, "2027-03-01");
    expect((await bwa({ zeitraum: "2025" })).form).toBe("43");
    const a = await bwa({ zeitraum: "2026" });
    expect(a).toMatchObject({ form: "01", vergleich: null });
    expect(a.hinweise).toContainEqual(expect.stringContaining("andere Gewinnermittlung"));
    await gleichDerSeite(a);
  });

  function rpc(token: string, method: string, params: Record<string, unknown> = {}) {
    return server.handleMcpRequest(
      new Request("http://localhost:3000/api/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
  }
});
