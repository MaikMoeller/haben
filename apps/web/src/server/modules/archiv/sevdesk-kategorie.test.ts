import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * #472: Belege aus sevDesk bekommen ihre Kategorie je Position aus dem Kontostamm des Buchungskontos
 * (sevdesk_accounting_types), zur Laufzeit; die Archivkopie bleibt unverändert. Bei GmbH und UG ordnet der Abgleich damit
 * Gesellschafter, Kapital, Darlehen und Steuern vom Einkommen ein, im Einzelunternehmen Privates und Darlehen, bei beiden die
 * Umsatzsteuer an das Finanzamt; die Übernahme offener Belege nimmt die Kategorie mit. In Buchhaltungsversion 2.0 steht das
 * Konto mit seinen Nummern in der Position (`accountDatev`); dieselben Fälle laufen dort ohne Kontostamm.
 * Kennungen, Nummern und Beträge erfunden.
 */

const pdf = (number: string) => new TextEncoder().encode(`%PDF-1.4\n% Beleg ${number} aus sevDesk\n%%EOF\n`);

/** Kontostamm je Konto: id → [skr03, skr04] */
const KONTEN: Record<string, [string | null, string | null]> = {
  kst: ["2200", "7600"],
  darlehen: ["0640", "3160"],
  gesellschafter: ["0730", "3510"],
  buero: ["4930", "6815"],
  tanken: ["4530", "6530"],
  widerspruch: ["4930", "6530"],
  ohneNummer: [null, null],
  ust: ["1780", "3820"],
  svz: ["1781", "3830"],
  ustForderung: ["1545", "1420"],
  ustForderungVorjahr: ["1546", "1422"],
  ustLaufendesJahr: ["1789", "3840"],
  ustVerbindlichkeit: ["1797", "3860"],
  entnahme: ["1800", "2100"],
  privatsteuern: ["1810", "2150"],
};

describe.skipIf(!testDatabaseUrl)("Kategorien aus dem Buchungskonto von sevDesk (Postgres)", () => {
  let sql: postgres.Sql;
  let lexoffice: typeof import("./lexoffice.ts") &
    typeof import("./umzug-abgleich.ts") &
    typeof import("./umzug-belege.ts") &
    typeof import("./umzug-umsatzsteuer.ts");
  let legacy: typeof import("./legacy-open.ts");
  let storage: typeof import("../../storage.ts");
  let importId: string;
  let version: "1.0" | "2.0";

  beforeAll(async () => {
    sql = await setupTestDb();
    lexoffice = {
      ...(await import("./lexoffice.ts")),
      ...(await import("./umzug-abgleich.ts")),
      ...(await import("./umzug-belege.ts")),
      ...(await import("./umzug-umsatzsteuer.ts")),
    };
    legacy = await import("./legacy-open.ts");
    storage = await import("../../storage.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  /** Beleg aus sevDesk wie vom Abruf gespeichert: Positionen mit Konto, Kategorien ohne Namen */
  async function voucher(values: {
    number: string;
    accounts: (string | null)[];
    net: number;
    tax?: number;
    date?: string;
    open?: boolean;
    file?: boolean;
    nets?: number[];
    direction?: "einnahme" | "ausgabe";
    contactName?: string;
    /** Tag der Zahlung, sonst das Belegdatum */
    paidOn?: string;
    /** Nummern im eingebetteten accountingType der Position (skr03, skr04), ohne accountDatev */
    embedded?: [string, string];
  }) {
    const tax = values.tax ?? 0;
    const each = values.net / values.accounts.length;
    const rate = tax === 0 ? 0 : 1900;
    const positions = values.accounts.map((a, i) => ({ id: `${values.number}-${i}`, ...(values.embedded ? embedded(a!, values.embedded) : account(a)) }));
    const categories = values.accounts.map((a, i) => ({
      categoryId: a ?? "",
      name: "",
      rate,
      net: values.nets?.[i] ?? each,
      tax: tax / values.accounts.length,
    }));
    const date = values.date ?? "2025-03-10";
    const payment = values.open
      ? { status: "open", openAmount: values.net + tax, paidDate: null, items: [] }
      : {
          status: "balanced",
          openAmount: 0,
          paidDate: values.paidOn ?? date,
          items: [{ type: "partPaymentFinancialTransaction", date: values.paidOn ?? date, amount: values.net + tax }],
          // Einnahmen mit belegter Einzelzahlung, sonst sperrt die Zahlungshistorie den Ist-Abgleich
          ...(values.direction === "einnahme" ? { history: "sevdesk" } : {}),
        };
    const [row] =
      await sql`insert into lexoffice_vouchers (lexoffice_id, source, import_id, type, direction, number, date, due_date, status, contact_name, net, tax, gross,
        taxes, categories, payment, raw)
      values (${`voucher/${values.number}`}, 'sevdesk', ${importId}, 'purchaseinvoice', ${values.direction ?? "ausgabe"}, ${values.number}, ${date}, ${date}, ${values.open ? "open" : "paid"},
        ${values.contactName ?? "Lieferant"}, ${values.net}, ${tax}, ${values.net + tax}, ${JSON.stringify([{ rate, net: values.net, tax }])}::jsonb, ${JSON.stringify(categories)}::jsonb,
        ${JSON.stringify(payment)}::jsonb, ${JSON.stringify({ id: values.number, creditDebit: values.direction === "einnahme" ? "D" : "C", positions })}::jsonb)
      returning id`;
    if (values.file) {
      const file = pdf(values.number);
      const sha = await storage.storeFile(file);
      await sql`insert into lexoffice_voucher_files (voucher_id, role, filename, mime_type, sha256, size)
        values (${row!.id}, 'pdf', ${`${values.number}.pdf`}, 'application/pdf', ${sha}, ${file.byteLength})`;
    }
    return row!.id as string;
  }

  /** Konto einer Position: 1.0 nur die ID (Kontostamm), 2.0 das Konto ganz, ohne Nummer nur als Verweis */
  function account(a: string | null) {
    if (!a) return { accountingType: null };
    if (version === "1.0") return { accountingType: { id: a, objectName: "AccountingType" } };
    const [number03, number] = KONTEN[a] ?? [];
    const numbers = number03 || number ? { number03, number, name: `Konto ${a}` } : {};
    return { accountingType: null, accountDatev: { id: a, objectName: "AccountDatev", ...numbers } };
  }

  /** Eingebettetes accountingType samt Nummern, wie in belege-credit-debit.json aus 2.0 (dort maskiert) */
  function embedded(id: string, [skr03, skr04]: [string, string]) {
    return { accountDatev: null, accountingType: { id, objectName: "AccountingType", skr03, skr04 } };
  }

  async function setup(rechtsform: "einzelunternehmen" | "gmbh", kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`delete from lexoffice_voucher_files`;
      await tx`delete from lexoffice_vouchers`;
      await tx`delete from sevdesk_accounting_types`;
      await tx`delete from lexoffice_imports`;
    });
    await leeren(sql)`truncate journal_lines, journal_entries, document_amounts, documents, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform)
      values (1, 'Nordlicht', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', ${kontenrahmen}, ${versteuerung}, ${rechtsform})`;
    const [run] = await sql`insert into lexoffice_imports (status, progress, source) values ('fertig', '{}'::jsonb, 'sevdesk') returning id`;
    importId = run!.id as string;
    // 2.0 kennt keinen Kontostamm: Die Nummern stehen in der Position
    for (const [id, [skr03, skr04]] of version === "1.0" ? Object.entries(KONTEN) : []) {
      await sql`insert into sevdesk_accounting_types (import_id, accounting_type_id, raw)
        values (${importId}, ${id}, ${JSON.stringify({ id, objectName: "AccountingType", skr03, skr04 })}::jsonb)`;
    }
    await voucher({ number: "B-1", accounts: ["buero"], net: 10_000, tax: 1_900 });
    await voucher({ number: "B-2", accounts: ["kst"], net: 500_000 });
    await voucher({ number: "B-3", accounts: ["darlehen"], net: 300_000 });
    await voucher({ number: "B-4", accounts: ["gesellschafter"], net: 200_000 });
    // Gemischt: Steuer und Bürobedarf, damit kein neutraler Beleg
    await voucher({ number: "B-5", accounts: ["kst", "buero"], net: 40_000 });
    // Nicht erkannt: ohne Antwort, ohne Nummer, Widerspruch SKR03/SKR04
    await voucher({ number: "B-6", accounts: ["fehlt"], net: 1_000 });
    await voucher({ number: "B-7", accounts: ["ohneNummer"], net: 2_000 });
    await voucher({ number: "B-8", accounts: ["widerspruch"], net: 3_000 });
    // Umsatzsteuer an das Finanzamt: Zahllast und Erstattung, ohne eigene Vorsteuer
    await voucher({ number: "B-9", accounts: ["ust"], net: 30_000, date: "2025-04-10", contactName: "Finanzamt Bremen-Mitte" });
    await voucher({ number: "B-10", accounts: ["ust"], net: 12_000, date: "2025-04-15", direction: "einnahme", contactName: "Finanzamt Bremen-Mitte" });
  }

  /** In keinem Monat Umsätze oder Ausgaben zu anderen Sätzen: Zahllast und Erstattung zählen dort nicht */
  const ohneAndereSaetze = (vat: { otherBase: number; otherPurchases: number }[]) =>
    expect(vat.map((m) => [m.otherBase, m.otherPurchases]).filter(([a, b]) => a !== 0 || b !== 0)).toEqual([]);

  const neutralOf = (neutral: { kind: string; count: number; abfluss: number }[]) => neutral.map((n) => [n.kind, n.count, n.abfluss]);

  describe.each(["1.0", "2.0"] as const)("Buchhaltungsversion %s", (v) => {
    beforeEach(() => {
      version = v;
    });

    it.each([
      ["SKR03", "ist"],
      ["SKR04", "soll"],
    ] as const)(
      "GmbH, %s, %s: Steuern vom Einkommen, Darlehen und Gesellschafter zählen im Abgleich und je Zeitraum neutral",
      async (kontenrahmen, versteuerung) => {
        await setup("gmbh", kontenrahmen, versteuerung);
        const { years } = await lexoffice.reconciliation();
        const year = years.find((y) => y.year === 2025)!;
        expect(year.ausgaben).toEqual({ count: 5, net: 56_000, tax: 1_900, gross: 57_900 });
        expect(year.einnahmen.count).toBe(0);
        expect(neutralOf(year.neutral)).toEqual([
          ["gesellschafter", 1, 200_000],
          ["kapital", 1, 300_000],
          ["ertragsteuern", 1, 500_000],
          ["umsatzsteuer", 2, 30_000],
        ]);
        expect(year.neutral.find((n) => n.kind === "umsatzsteuer")?.zufluss).toBe(12_000);
        expect(year.vat.find((m) => m.month === "2025-03")).toMatchObject({ kz66: 1_900 });
        ohneAndereSaetze(year.vat);

        const period = await lexoffice.legacyVouchersForPeriod({ period: "2025", direction: "alle", search: "", withPayments: true, limit: 50 });
        expect(period.vouchers.map((v) => v.number)).toEqual(["B-1", "B-5", "B-6", "B-7", "B-8"]);
        expect(neutralOf(period.neutral)).toEqual(neutralOf(year.neutral));

        // Die Archivkopie bleibt, wie sie abgerufen wurde
        const [row] = await sql`select categories from lexoffice_vouchers where number = 'B-2'`;
        expect(row!.categories).toEqual([{ categoryId: "kst", name: "", rate: 0, net: 500_000, tax: 0 }]);
      },
    );

    it.each([
      ["SKR03", "ist"],
      ["SKR04", "soll"],
    ] as const)(
      "Einzelunternehmen, %s, %s: Privates, Darlehen und Umsatzsteuer an das Finanzamt zählen im Abgleich und je Zeitraum neutral",
      async (kontenrahmen, versteuerung) => {
        await setup("einzelunternehmen", kontenrahmen, versteuerung);
        await voucher({ number: "B-11", accounts: ["entnahme"], net: 150_000 });
        await voucher({ number: "B-12", accounts: ["privatsteuern"], net: 80_000 });
        // Gemischt mit einer Betriebsausgabe: bleibt Ausgabe
        await voucher({ number: "B-13", accounts: ["entnahme", "buero"], net: 6_000 });
        const { years } = await lexoffice.reconciliation();
        const year = years.find((y) => y.year === 2025)!;
        // Bürobedarf, Gemischtes und nicht Erkanntes; Körperschaftsteuer und Gesellschafter kennt ein Einzelunternehmen nicht als Ausnahme
        expect(year.ausgaben).toEqual({ count: 8, net: 762_000, tax: 1_900, gross: 763_900 });
        expect(year.einnahmen.count).toBe(0);
        expect(neutralOf(year.neutral)).toEqual([
          ["privat", 2, 230_000],
          ["kapital", 1, 300_000],
          ["umsatzsteuer", 2, 30_000],
        ]);
        expect(year.neutral.find((n) => n.kind === "umsatzsteuer")?.zufluss).toBe(12_000);
        expect(year.vat.find((m) => m.month === "2025-03")).toMatchObject({ kz66: 1_900 });
        ohneAndereSaetze(year.vat);

        const period = await lexoffice.legacyVouchersForPeriod({ period: "2025", direction: "alle", search: "", withPayments: true, limit: 50 });
        expect(period.vouchers.map((v) => v.number).sort()).toEqual(["B-1", "B-13", "B-2", "B-4", "B-5", "B-6", "B-7", "B-8"]);
        expect(neutralOf(period.neutral)).toEqual(neutralOf(year.neutral));
      },
    );

    it("Einzelunternehmen: eine offene Zahllast aus sevDesk wird nicht übernommen, sondern im Bankabgleich zugeordnet", async () => {
      await setup("einzelunternehmen", "SKR03", "ist");
      await voucher({ number: "B-14", accounts: ["ust"], net: 25_000, date: "2025-12-10", open: true, file: true, contactName: "Finanzamt Bremen-Mitte" });
      const items = await legacy.openLegacyItems("2025-12-31");
      expect(items.find((i) => i.number === "B-14")?.blocker).toMatch(
        /^Umsatzsteuer an das Finanzamt.*als „Umsatzsteuer-Voranmeldung \(Zahlung oder Erstattung\)“ zuordnen, aus Jahreserklärung oder Bescheid als „Steuerzahlung“$/,
      );
    });

    it("Einzelunternehmen: eine offene Sondervorauszahlung verweist auf ihren eigenen Zweck im Bankabgleich", async () => {
      await setup("einzelunternehmen", "SKR04", "soll");
      await voucher({ number: "B-15", accounts: ["svz"], net: 40_000, date: "2025-12-10", open: true, file: true, contactName: "Finanzamt Bremen-Mitte" });
      const items = await legacy.openLegacyItems("2025-12-31");
      expect(items.find((i) => i.number === "B-15")?.blocker).toMatch(
        /als „Sondervorauszahlung bei Dauerfristverlängerung \(Zahlung oder Erstattung\)“ zuordnen$/,
      );
    });

    it("Ist: eine im Folgejahr gezahlte Erstattung zählt neutral nur im Jahr ihres Belegs, wie im Abgleich", async () => {
      await setup("einzelunternehmen", "SKR03", "ist");
      await voucher({
        number: "B-16",
        accounts: ["ust"],
        net: 7_000,
        date: "2025-12-20",
        paidOn: "2026-01-08",
        direction: "einnahme",
        contactName: "Finanzamt Bremen-Mitte",
      });
      const vorjahr = await lexoffice.legacyVouchersForPeriod({ period: "2025", direction: "alle", search: "", withPayments: true, limit: 50 });
      const folgejahr = await lexoffice.legacyVouchersForPeriod({ period: "2026", direction: "alle", search: "", withPayments: true, limit: 50 });
      expect(vorjahr.neutral.find((n) => n.kind === "umsatzsteuer")?.zufluss).toBe(19_000);
      expect(folgejahr.neutral).toEqual([]);
    });

    it("zeigt in der Belegansicht die Kategorie je Position, nicht Erkanntes als Sonstiges mit dem Konto", async () => {
      await setup("einzelunternehmen", "SKR03", "soll");
      const names = async (number: string) => {
        const [{ id }] = (await sql`select id from lexoffice_vouchers where number = ${number}`) as unknown as [{ id: string }];
        return (await lexoffice.legacyVoucherDetail(id))!.voucher.categories.map((c) => c.name);
      };
      expect(await names("B-5")).toEqual(["Körperschaftsteuer", "Bürobedarf"]);
      expect(await names("B-3")).toEqual(["Darlehen"]);
      expect(await names("B-6")).toEqual(["Sonstiges (Buchungskonto fehlt nicht erkannt)"]);
      expect(await names("B-7")).toEqual(["Sonstiges (Buchungskonto ohneNummer nicht erkannt)"]);
      expect(await names("B-8")).toEqual(["Sonstiges (Buchungskonto widerspruch nicht erkannt)"]);
    });

    it("übernimmt einen offenen Ausgabebeleg mit der Kategorie des Buchungskontos je Position, nicht Erkanntes als Sonstiges", async () => {
      await setup("einzelunternehmen", "SKR03", "ist");
      const tanken = await voucher({
        number: "B-20",
        accounts: ["buero", "tanken"],
        nets: [1_000, 8_000],
        net: 9_000,
        tax: 1_710,
        date: "2025-12-01",
        open: true,
        file: true,
      });
      const unklar = await voucher({ number: "B-21", accounts: ["widerspruch"], net: 5_000, tax: 950, date: "2025-12-02", open: true, file: true });
      await legacy.takeOverAll("test-user", "2025-12-31");
      const categories = async (id: string) =>
        (
          await sql`select s.category, s.net from document_splits s join documents d on d.id = s.document_id where d.lexoffice_voucher_id = ${id} order by s.position`
        ).map((s) => [s.category, Number(s.net)]);
      expect(await categories(tanken)).toEqual([
        ["buero", 1_000],
        ["kfzBetrieb", 8_000],
      ]);
      expect(await categories(unklar)).toEqual([["sonstiges", 5_000]]);
    });
  });

  it.each([
    ["1.0", "SKR03", "ist"],
    ["2.0", "SKR04", "soll"],
  ] as const)(
    "%s, %s, %s: Forderungen, Verbindlichkeiten und laufendes Jahr der Umsatzsteuer zählen neutral, offen werden sie kein Beleg",
    async (v, kontenrahmen, versteuerung) => {
      version = v;
      await setup("einzelunternehmen", kontenrahmen, versteuerung);
      const finanzamt = { contactName: "Finanzamt Bremen-Mitte", date: "2025-05-12" };
      const erstattung = { ...finanzamt, direction: "einnahme" } as const;
      await voucher({ number: "B-40", accounts: ["ustForderung"], net: 5_000, ...erstattung });
      await voucher({ number: "B-41", accounts: ["ustForderungVorjahr"], net: 3_000, ...erstattung });
      await voucher({ number: "B-42", accounts: ["ustVerbindlichkeit"], net: 9_000, ...finanzamt });
      const laufend = await voucher({ number: "B-43", accounts: ["ustLaufendesJahr"], net: 4_000, ...finanzamt });
      await voucher({ number: "B-44", accounts: ["ustVerbindlichkeit"], net: 25_000, ...finanzamt, date: "2025-12-10", open: true, file: true });

      const { years } = await lexoffice.reconciliation();
      const year = years.find((y) => y.year === 2025)!;
      // Nur die Belege aus setup(); Zahllast und Erstattung auf 1780 bzw. 3820 stehen dort schon neutral
      expect(year.ausgaben).toEqual({ count: 7, net: 756_000, tax: 1_900, gross: 757_900 });
      expect(year.einnahmen.count).toBe(0);
      expect(year.neutral.find((n) => n.kind === "umsatzsteuer")).toMatchObject({ count: 7, abfluss: 68_000, zufluss: 20_000 });
      ohneAndereSaetze(year.vat);

      expect((await lexoffice.legacyVoucherDetail(laufend))!.voucher.categories.map((c) => c.name)).toEqual(["Umsatzsteuerforderungen und -verbindlichkeiten"]);
      const items = await legacy.openLegacyItems("2025-12-31");
      expect(items.find((i) => i.number === "B-44")?.blocker).toMatch(/^Umsatzsteuer an das Finanzamt – kein Beleg in Haben/);
    },
  );

  it.each(["SKR03", "SKR04"] as const)("2.0, %s: eingebettetes accountingType mit Nummern zählt ohne Kontostamm", async (kontenrahmen) => {
    version = "2.0";
    await setup("einzelunternehmen", kontenrahmen, "ist");
    const entnahme = await voucher({ number: "B-30", accounts: ["19"], net: 70_000, embedded: ["1800", "2100"] });
    await voucher({ number: "B-31", accounts: ["8"], net: 1_000, embedded: ["4930", "6815"] });
    const { years } = await lexoffice.reconciliation();
    const year = years.find((y) => y.year === 2025)!;
    expect(year.neutral.find((n) => n.kind === "privat")).toMatchObject({ count: 1, abfluss: 70_000 });
    expect((await lexoffice.legacyVoucherDetail(entnahme))!.voucher.categories.map((c) => c.name)).toEqual(["Privatentnahmen"]);
  });

  it("1.0: eine Antwort im Kontostamm geht den Nummern in der Position vor", async () => {
    version = "1.0";
    await setup("einzelunternehmen", "SKR03", "ist");
    // Kontostamm „buero“: 4930 / 6815; die Position nennt die Nummern der Privatentnahme
    const id = await voucher({ number: "B-32", accounts: ["buero"], net: 5_000, embedded: ["1800", "2100"] });
    expect((await lexoffice.legacyVoucherDetail(id))!.voucher.categories.map((c) => c.name)).toEqual(["Bürobedarf"]);
  });
});
