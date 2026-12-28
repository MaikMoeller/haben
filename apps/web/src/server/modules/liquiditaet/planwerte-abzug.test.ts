import { readFileSync } from "node:fs";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { PlanEingabe } from "../auswertungen/index.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import type { DauerbelegInput } from "../belege/dauerbelege.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";
import { ACTOR, AUSHILFE, dkbCsv, firma, GGF, kunde } from "./test-liquiditaet.ts";

const HEUTE = "2026-11-20";
vi.mock("../../today.ts", () => ({ today: () => "2026-11-20" }));

/*
 * Rest des Plans (#3933): Was jede Quelle der Vorschau vom Plan abzieht, je Quelle ein Fall mit einem Betrag, den der Plan nicht
 * einzeln kennt. Verträge im Plan und die ganze Vorschau prüft planwerte.test.ts. Alle Daten sind erfunden.
 */
describe.skipIf(!testDatabaseUrl)("Liquiditätsvorschau: Abzug vom Plan je Quelle (Postgres, #3933)", () => {
  let sql: postgres.Sql;
  let auswertungen: typeof import("../auswertungen/index.ts");
  let bank: typeof import("../bank/index.ts");
  let dauer: typeof import("../belege/dauerbelege.ts");
  let documents: typeof import("../belege/documents.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let lohn: typeof import("../lohn/index.ts");
  let vorschau: typeof import("./vorschau.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    auswertungen = await import("../auswertungen/index.ts");
    bank = await import("../bank/index.ts");
    dauer = await import("../belege/dauerbelege.ts");
    documents = await import("../belege/documents.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    lohn = await import("../lohn/index.ts");
    vorschau = await import("./vorschau.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate business_plan_values, business_plans, payslip_cancellations, payslips, payroll_runs, employees cascade`;
  });

  const FIRMEN = [
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const;

  type Kostenart = PlanEingabe["zeilen"][number]["kostenart"];
  /** Plan 2026 mit einer geschätzten Zeile, jeden Monat derselbe Betrag */
  const plan = (kostenart: Kostenart, betrag: number) =>
    auswertungen.planAnlegen(ACTOR, 2026, {
      ...{ basis: { von: "2025-01-01", bis: "2025-12-31" }, verteilung: "gleichmaessig", regler: 0, reglerJeKostenart: {} },
      zeilen: [
        {
          ...{ kostenart, herkunft: "vorjahr", herkunftId: null, bezeichnung: "", ausgenommen: null },
          ...{ basis: Array<number>(12).fill(betrag), betraege: Array<number>(12).fill(betrag) },
        },
      ],
    });

  const posten = async (optionen?: Parameters<typeof vorschau.liquiditaetsvorschau>[2]) =>
    (await vorschau.liquiditaetsvorschau(HEUTE, "13w", optionen)).vorschau.zeitraeume.flatMap((z) => z.posten);
  /** Der Rest im November und Dezember, mit Steuer */
  const rest = async (optionen?: Parameters<typeof posten>[0]) => {
    const alle = (await posten(optionen)).filter((p) => p.quelle.art === "planeinnahme" || p.quelle.art === "planausgabe");
    return ["2026-11-30", "2026-12-31"].map((tag) => alle.filter((p) => p.datum === tag).reduce((s, p) => s + p.betrag, 0));
  };

  /** Umsätze im Auszug, je mit eigenem Verwendungszweck; liefert die id zum Zweck */
  async function auszug(zeilen: Parameters<typeof dkbCsv>[0]) {
    await bank.importStatement(ACTOR, dkbCsv(zeilen), null);
    return async (zweck: string) => (await sql<{ id: string }[]>`select id from bank_transactions where purpose = ${zweck}`)[0]!.id;
  }

  /** Gebuchter Beleg über Werbung, 100 € netto */
  async function werbung(dueDate: string, datei = { bytes: new TextEncoder().encode("%PDF-1.4\n%%EOF\n"), filename: "Anzeige.pdf" }) {
    const { id } = await documents.uploadDocument(ACTOR, datei);
    await documents.updateDocument(
      ACTOR,
      id,
      mitKontierung({
        ...{ supplierName: "Anzeigenblatt", supplierUstId: "", supplierContactId: null, invoiceNumber: "A-1", documentDate: "2026-10-16" },
        ...{ dueDate, category: "werbung", payment: "bank", note: "", privateShare: 0, reverseCharge: null },
        amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }],
      }),
    );
    await documents.bookDocument(ACTOR, id);
    return id;
  }

  it.each(FIRMEN)(
    "teilbezahlte Rechnung: der gezahlte und der offene Teil je ohne Steuer (%s, %s)",
    async (kontenrahmen, versteuerung) => {
      await firma(sql, { kontenrahmen, versteuerung });
      const draft = await invoices.createDraft(ACTOR, {
        ...{ contactId: await kunde(contacts), issueDate: "2026-11-02", serviceFrom: null, serviceTo: null, paymentTermDays: 14, format: "zugferd", note: "" },
        lines: [{ description: "Beratung", quantity: 1000, unit: "Std." as const, unitPrice: 200_000, taxRate: 1900 as const }],
      });
      const { id } = await invoices.finalizeInvoice(ACTOR, draft.id, kleinunternehmerStand);
      const umsatz = await auszug([["10.11.26", "Nordwerk", "Teil", "595,00"]]);
      await bank.allocate(ACTOR, { kind: "invoice", transactionId: await umsatz("Teil"), invoiceId: id, amount: 59_500 });
      await plan("erloese", 500_000);
      expect(await rest()).toEqual([357_000, 595_000]);
    },
    30_000,
  );

  it.each(FIRMEN)(
    "teilbezahlter Beleg, überfällig seit Oktober: zählt im laufenden Monat (%s, %s)",
    async (kontenrahmen, versteuerung) => {
      await firma(sql, { kontenrahmen, versteuerung });
      const documentId = await werbung("2026-10-30");
      await plan("werbeReise", 40_000);
      expect(await rest()).toEqual([35_700, 47_600]);
      const umsatz = await auszug([["10.11.26", "Anzeigenblatt", "Teil", "-59,50"]]);
      await bank.allocate(ACTOR, { kind: "document", transactionId: await umsatz("Teil"), documentId, amount: -5_950 });
      expect(await rest()).toEqual([35_700, 47_600]);
    },
    30_000,
  );

  it.each(FIRMEN)(
    "wiederkehrende Rechnung, die der Plan nicht kennt, ohne Steuer (%s, %s)",
    async (kontenrahmen, versteuerung) => {
      await firma(sql, { kontenrahmen, versteuerung });
      const lines = [{ description: "Wartung", quantity: 1000, unit: "Std.", unitPrice: 100_000, taxRate: 1900 }];
      await sql`insert into recurring_invoices (name, active, contact_id, payment_term_days, lines, recurrence, anchor_day, next_date)
      values ('Wartung', true, ${await kunde(contacts)}, 14, ${JSON.stringify(lines)}::jsonb, 'P1M', 1, '2026-12-01')`;
      await plan("erloese", 400_000);
      expect(await rest()).toEqual([476_000, 357_000]);
    },
    30_000,
  );

  it.each(FIRMEN)(
    "Abschlag aus einem Zahlungsplan, ohne Steuer (%s, %s)",
    async (kontenrahmen, versteuerung) => {
      await firma(sql, { kontenrahmen, versteuerung });
      const draft = await invoices.createQuoteDraft(ACTOR, {
        ...{
          contactId: await kunde(contacts),
          issueDate: "2026-11-02",
          validUntil: "2026-12-31",
          serviceFrom: "2026-11-16",
          serviceTo: "2027-06-30",
          note: "",
        },
        lines: [{ description: "Umbau", quantity: 1000, unit: "Psch." as const, unitPrice: 1_000_000, taxRate: 1900 as const }],
        paymentPlan: [
          { label: "Anzahlung", share: { kind: "prozent", value: 3_000 }, due: "Auftrag" },
          { label: "Schluss", share: { kind: "rest" }, due: "Abnahme" },
        ],
      });
      const quote = await invoices.finalizeQuote(ACTOR, draft.id);
      await invoices.setQuoteDecision(ACTOR, quote.id, "angenommen");
      await sql`update quotes set decided_at = '2026-11-20T09:00:00Z' where id = ${quote.id}`;
      // Entwurf der Anzahlung über 3.000 € netto vom 20.11., fällig am 04.12.
      await invoices.abschlagFromPlan(ACTOR, quote.id, HEUTE, 0, null);
      await plan("erloese", 500_000);
      expect(await rest()).toEqual([595_000, 238_000]);
    },
    30_000,
  );

  it.each([
    ["mit Vorsteuerabzug", {}, 20_000],
    ["ohne Vorsteuerabzug", { ohne_vorsteuerabzug: true }, 4_800],
    ["Kleinunternehmer", { kleinunternehmer: true }, 4_800],
  ])(
    "Dauerbeleg, den der Plan nicht kennt: netto oder mit der nicht abziehbaren Steuer (%s)",
    async (_, felder, dezember) => {
      await firma(sql, { kontenrahmen: "SKR03", versteuerung: "ist" });
      if (Object.keys(felder).length > 0) await sql`update company set ${sql(felder)}`;
      // Ohne Verlauf gilt der Stand der Firmendaten für jeden Tag, nicht erst ab dem echten heute
      await leeren(sql)`truncate kleinunternehmer_changes`;
      await dauer.createDauerbeleg(
        ACTOR,
        {
          ...{ name: "Büromiete", supplierName: "Hafen Immobilien", payment: "bank", taxShown: true, recurrence: "P1M", nextDate: "2026-12-03", endDate: null },
          amounts: [{ taxRate: 1900, net: 80_000, tax: 15_200, category: "miete" }],
        } as DauerbelegInput,
        { bytes: new TextEncoder().encode("%PDF-1.4\n%%EOF\n"), filename: "Mietvertrag.pdf" },
      );
      await plan("raum", 100_000);
      expect(await rest()).toEqual([100_000, dezember]);
    },
    30_000,
  );

  it("Löhne, Lohnsteuer und Beiträge gehen von den Personalkosten ab", async () => {
    await firma(sql, { rechtsform: "gmbh", kontenrahmen: "SKR04", versteuerung: "soll" });
    await lohn.saveEmployee(ACTOR, null, GGF);
    await lohn.saveEmployee(ACTOR, null, AUSHILFE);
    await lohn.abrechnen(ACTOR, { year: 2026, month: 11, zahltag: "2026-11-30" });
    for (const p of await sql<{ id: string }[]>`select id from payslips`) await lohn.festschreiben(ACTOR, { id: p.id }, HEUTE);
    await plan("personal", 2_000_000);
    const alle = await posten();
    const jeMonat = (art: string) =>
      ["2026-11", "2026-12"].map((monat) => alle.filter((p) => p.quelle.art === art && p.datum.startsWith(monat)).reduce((s, p) => s + p.betrag, 0));
    const quellen = ["lohn", "lohnsteuer", "sozialversicherung"].map(jeMonat);
    // Jede Quelle kommt vor, sonst prüfte der Fall sie nicht
    for (const [november, dezember] of quellen) expect(november! + dezember!).toBeGreaterThan(0);
    expect(await rest()).toEqual([0, 1].map((i) => 2_000_000 - quellen.reduce((s, q) => s + q[i]!, 0)));
  }, 30_000);

  it("Zinsanteil eines Darlehens, das der Plan nicht kennt; die Tilgung geht nicht ab", async () => {
    await firma(sql, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const loanId = await bank.createLoan(ACTOR, { name: "Hausbank", lender: "bank", term: "ohne", purpose: "betrieb", openingBalance: 0, openingDate: null });
    const umsatz = await auszug([
      ["02.06.26", "Hausbank", "Auszahlung", "20.000,00"],
      ["12.10.26", "Hausbank", "Rate Oktober", "-1.000,00"],
      ["12.11.26", "Hausbank", "Rate November", "-1.000,00"],
    ]);
    await bank.allocate(ACTOR, { kind: "darlehen", transactionId: await umsatz("Auszahlung"), amount: 20_000_00, darlehen: { loanId, part: "auszahlung" } });
    for (const rate of ["Rate Oktober", "Rate November"])
      await bank.allocateSplit(ACTOR, {
        transactionId: await umsatz(rate),
        parts: [
          { kind: "darlehen", amount: -800_00, darlehen: { loanId, part: "tilgung" } },
          { kind: "darlehen", amount: -200_00, darlehen: { loanId, part: "zins" } },
        ],
      });
    await plan("zinsaufwand", 30_000);
    expect(await rest()).toEqual([10_000, 10_000]);
  }, 30_000);

  it("der Schalter für Skonto ändert den Rest nicht", async () => {
    await firma(sql, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const xml = readFileSync(new URL("../../../test-fixtures/erechnung/cii-prefixes.xml", import.meta.url), "utf8").replace(
      "<a:SpecifiedTradePaymentTerms>",
      "<a:SpecifiedTradePaymentTerms><a:Description>#SKONTO#TAGE=40#PROZENT=2.00#\n</a:Description></a:SpecifiedTradePaymentTerms><a:SpecifiedTradePaymentTerms>",
    );
    const id = await werbung("2026-11-30", { bytes: new TextEncoder().encode(xml), filename: "RE-1.xml" });
    await plan("werbeReise", 40_000);
    const zahlbetrag = async (skonto: boolean) => (await posten({ skonto })).find((p) => p.quelle.id === id)!.betrag;
    expect(await zahlbetrag(true)).toBeLessThan(await zahlbetrag(false));
    expect(await rest({ skonto: true })).toEqual([35_700, 47_600]);
  }, 30_000);
});
