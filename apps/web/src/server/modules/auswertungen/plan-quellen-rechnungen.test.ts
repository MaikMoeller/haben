import { bwaZeitraum, form01KostenartZeile, WIRTSCHAFTSJAHR_KALENDERJAHR } from "@haben/core";
import { describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { nachts } from "../../test-kombinationen.ts";
import {
  actor,
  auswertungen,
  beleg,
  kurz,
  MONATE,
  planUmgebung,
  rechnungen,
  rechnungslauf,
  type RecurringInput,
  reset,
  sql,
  vorschlag,
  wartung,
  zaehlt,
} from "./test-plan-quellen.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

const uhr = vi.hoisted(() => ({ heute: "2027-01-20" }));
vi.mock("../../today.ts", () => ({ today: () => uhr.heute }));

/* Storno, Ersatz, Korrektur, Leistungszeitraum und Preis (#1611). Alle Daten sind erfunden. */
describe.skipIf(!testDatabaseUrl)("Wiederkehrende Rechnungen im Plan (Postgres, #1611)", () => {
  planUmgebung(uhr);

  it("zusammengefasste Vorlagen (#2462): der angelegte Termin zählt einmal, die Beträge stehen bei der ersten", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox");
    const erste = await wartung({ nextDate: "2027-01-10", recurrence: "P1Y" });
    await rechnungen.createRecurring(actor, { ...erste, name: "Zusatz" } as RecurringInput);
    await rechnungslauf();
    expect(await sql`select count(*)::int as n from invoices`).toEqual([{ n: 1 }]);
    const zeilen = (await vorschlag()).filter((z) => z.herkunft === "wiederkehrend");
    expect(kurz(zeilen.filter((z) => !z.ausgenommen))).toEqual(["erloese wiederkehrend Wartung 100000"]);
  }, 60_000);

  it("ein Storno gehört zur Vorlage seiner Rechnung und bleibt nicht als negativer Rest stehen", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await wartung({ nextDate: "2026-02-10", recurrence: "P1M" });
    await rechnungen.runDueRecurring("2026-03-20", kleinunternehmerStand);
    const entwuerfe = await sql`select id from invoices order by issue_date`;
    for (const { id } of entwuerfe) await rechnungen.finalizeInvoice(actor, id as string, kleinunternehmerStand);
    await rechnungen.cancelInvoice(actor, entwuerfe[0]!.id as string, "2026-03-20");
    await sql`update recurring_invoices set next_date = '2027-02-10'`;
    expect((await vorschlag()).filter((z) => z.kostenart === "erloese").map((z) => z.herkunft)).toEqual(["wiederkehrend"]);
  });

  it("stornierte und von Hand ersetzte Rechnung einer Vorlage zählt nicht doppelt", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    const v = await wartung({ nextDate: "2026-01-10", recurrence: "P1M" });
    uhr.heute = "2026-12-28";
    await rechnungen.runDueRecurring(uhr.heute, kleinunternehmerStand);
    for (const { id } of await sql`select id from invoices where status = 'draft' order by issue_date`)
      await rechnungen.finalizeInvoice(actor, id as string, kleinunternehmerStand);
    const [letzte] = await sql`select id from invoices where issue_date = '2026-12-10'`;
    await rechnungen.cancelInvoice(actor, letzte!.id as string, "2026-12-28");
    const [c] = await sql`select contact_id from recurring_invoices where id = ${v.id}`;
    const neu = await rechnungen.createDraft(actor, {
      ...{ contactId: c!.contact_id as string, issueDate: "2026-12-28", serviceFrom: null, serviceTo: null, paymentTermDays: 14, format: "zugferd", note: "" },
      lines: [{ description: "Wartung", quantity: 1000, unit: "Psch.", unitPrice: 50_000, taxRate: 1900 }],
    });
    await rechnungen.finalizeInvoice(actor, neu.id, kleinunternehmerStand);
    uhr.heute = "2027-01-05";
    expect(kurz(zaehlt(await vorschlag(), "erloese"))).toEqual(["erloese wiederkehrend Wartung 600000"]);
  });

  it("Vorlage alle zwei Jahre ohne Termin im Planjahr: der Betrag des Vorjahres zählt nicht", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    const { id: alt } = await wartung({ nextDate: "2026-03-10", recurrence: "P2Y" });
    await wartung({
      name: "Betreuung",
      nextDate: "2026-01-10",
      recurrence: "P1M",
      lines: [{ description: "B", quantity: 1000, unit: "Psch.", unitPrice: 50_000, taxRate: 1900 }] as never,
    });
    await rechnungen.runDueRecurring("2027-01-20", kleinunternehmerStand);
    for (const { id } of await sql`select id from invoices where status = 'draft' order by issue_date`)
      await rechnungen.finalizeInvoice(actor, id as string, kleinunternehmerStand);
    expect((await sql`select next_date::text as d from recurring_invoices where id = ${alt}`)[0]!.d).toBe("2028-03-10");
    expect(kurz(zaehlt(await vorschlag(), "erloese"))).toEqual(["erloese wiederkehrend Betreuung 600000"]);
  });

  it("Bilanz, zwei Jahre im Voraus: die Rechnung zählt am Ende der Leistung wie gebucht", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await beleg("2026-01-05", 1_000, "Lagerbox");
    await wartung({ nextDate: "2025-04-10", recurrence: "P2Y", servicePeriod: "laufend" });
    await rechnungen.runDueRecurring("2026-12-01", kleinunternehmerStand);
    for (const { id } of await sql`select id from invoices where status = 'draft'`)
      await rechnungen.finalizeInvoice(actor, id as string, kleinunternehmerStand);
    expect((await vorschlag()).find((z) => z.herkunft === "wiederkehrend")?.betraege.flatMap((b, i) => (b ? [i + 1] : []))).toEqual([3]);
  });

  it("laufendes Jahr: schon gestellte Rechnungen der Vorlage zählen mit", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    uhr.heute = "2027-07-20";
    await wartung({ nextDate: "2027-02-10" });
    await rechnungslauf();
    expect(kurz((await vorschlag()).filter((z) => z.herkunft === "wiederkehrend"))).toEqual(["erloese wiederkehrend Wartung 200000"]);
  }, 60_000);

  it("Vorlage mit Bruttopreisen: der Erlös ist netto", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await wartung({
      nextDate: "2027-02-10",
      recurrence: "P1Y",
      priceMode: "brutto",
      lines: [{ description: "W", quantity: 1000, unit: "Psch.", unitPrice: 119_00, taxRate: 1900 }] as never,
    });
    expect(kurz((await vorschlag()).filter((z) => z.herkunft === "wiederkehrend"))).toEqual(["erloese wiederkehrend Wartung 10000"]);
  }, 60_000);

  nachts(
    "nicht steuerbarer Schadenersatz plant in der Zeile, in der die BWA ihn zeigt",
    async () => {
      await reset({ rechtsform: "gmbh", versteuerung: "soll" });
      await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
      await wartung({
        nextDate: "2027-02-10",
        recurrence: "P1Y",
        taxTreatment: "nicht_steuerbar",
        exemptionReason: "Schadenersatz",
        lines: [{ description: "W", quantity: 1000, unit: "Psch.", unitPrice: 50_000, taxRate: 0 }] as never,
      });
      const plan = (await vorschlag()).filter((z) => z.herkunft === "wiederkehrend").map((z) => z.kostenart);
      uhr.heute = "2027-02-28";
      await rechnungen.runDueRecurring(uhr.heute, kleinunternehmerStand);
      for (const { id } of await sql`select id from invoices where status = 'draft'`)
        await rechnungen.finalizeInvoice(actor, id as string, kleinunternehmerStand);
      const { zeilen } = await auswertungen.bwaBericht(bwaZeitraum("monat", 2027, 2, WIRTSCHAFTSJAHR_KALENDERJAHR), "keiner");
      expect(plan.map((k) => form01KostenartZeile(k))).toEqual(zeilen.filter((z) => z.art === "zeile" && z.betrag !== 0).map((z) => z.key));
    },
    60_000,
  );

  it("Vorlage mit Ende vor dem Planjahr, aber noch aktiv: beendet, nicht nur ohne Termin", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await wartung({ endDate: "2026-12-31" });
    await rechnungslauf();
    await sql`update recurring_invoices set active = true, next_date = '2027-03-10'`;
    expect(kurz(await vorschlag())).toEqual(["erloese wiederkehrend Wartung Wiederkehrende Rechnung beendet oder pausiert 200000"]);
  });

  it("Korrektur, dann Storno der Rechnung und Ersatz von Hand: nichts doppelt", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    const v = await wartung({
      nextDate: "2026-01-10",
      recurrence: "P1M",
      lines: [
        { description: "A", quantity: 1000, unit: "Psch.", unitPrice: 40_000, taxRate: 1900 },
        { description: "B", quantity: 1000, unit: "Psch.", unitPrice: 10_000, taxRate: 1900 },
      ] as never,
    });
    uhr.heute = "2026-12-28";
    await rechnungen.runDueRecurring(uhr.heute, kleinunternehmerStand);
    for (const { id } of await sql`select id from invoices where status = 'draft' order by issue_date`)
      await rechnungen.finalizeInvoice(actor, id as string, kleinunternehmerStand);
    const [letzte] = await sql`select id from invoices where issue_date = '2026-12-10'`;
    const [zeile] = await sql`select id from invoice_lines where invoice_id = ${letzte!.id} order by position desc limit 1`;
    const korrektur = await rechnungen.createCorrection(actor, letzte!.id as string, uhr.heute, { kind: "zeilen", lineIds: [zeile!.id as string] } as never);
    await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    uhr.heute = "2027-01-05";
    const nurKorrektur = kurz((await vorschlag()).filter((z) => !z.ausgenommen));
    expect(nurKorrektur).toEqual(["erloese wiederkehrend Wartung 600000"]);
    uhr.heute = "2026-12-28";
    await rechnungen.cancelInvoice(actor, letzte!.id as string, uhr.heute);
    const [c] = await sql`select contact_id from recurring_invoices where id = ${v.id}`;
    const neu = await rechnungen.createDraft(actor, {
      ...{ contactId: c!.contact_id as string, issueDate: "2026-12-28", serviceFrom: null, serviceTo: null, paymentTermDays: 14, format: "zugferd", note: "" },
      lines: [{ description: "Wartung", quantity: 1000, unit: "Psch.", unitPrice: 50_000, taxRate: 1900 }],
    });
    await rechnungen.finalizeInvoice(actor, neu.id, kleinunternehmerStand);
    uhr.heute = "2027-01-05";
    expect(kurz((await vorschlag()).filter((z) => !z.ausgenommen))).toEqual(["erloese wiederkehrend Wartung 600000"]);
  }, 60_000);

  nachts(
    "Preis einer wiederkehrenden Rechnung im laufenden Jahr geändert: Gestellte Rechnungen behalten ihren Betrag",
    async () => {
      await reset({ rechtsform: "gmbh", versteuerung: "soll" });
      await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
      const { id } = await wartung({ nextDate: "2027-01-10", recurrence: "P1M" });
      uhr.heute = "2027-03-20";
      await rechnungslauf();
      await sql`update recurring_invoices set lines = jsonb_set(lines, '{0,unitPrice}', '60000') where id = ${id}`;
      expect((await vorschlag()).find((z) => z.herkunft === "wiederkehrend")!.betraege).toEqual(MONATE.map((_, i) => (i < 3 ? 50_000 : 60_000)));
    },
    60_000,
  );

  const position = (d: string, p: number) => ({ description: d, quantity: 1000, unit: "Psch.", unitPrice: p, taxRate: 1900 });

  it("stornierte Rechnung mit Ersatz zu neuem Preis: Es zählt nicht der Betrag der stornierten", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await wartung({ nextDate: "2027-01-10", recurrence: "P1M" });
    await rechnungen.runDueRecurring(uhr.heute, kleinunternehmerStand);
    const [r] = await sql`select id, contact_id from invoices`;
    await rechnungen.finalizeInvoice(actor, r!.id as string, kleinunternehmerStand);
    await rechnungen.cancelInvoice(actor, r!.id as string, uhr.heute);
    const neu = await rechnungen.createDraft(actor, {
      ...{ contactId: r!.contact_id as string, issueDate: uhr.heute, serviceFrom: null, serviceTo: null, paymentTermDays: 14, format: "zugferd", note: "" },
      ...{ lines: [position("Wartung", 60_000)] },
    } as never);
    await rechnungen.finalizeInvoice(actor, neu.id, kleinunternehmerStand);
    await sql`update recurring_invoices set lines = jsonb_set(lines, '{0,unitPrice}', '60000') where id = ${id}`;
    expect((await vorschlag()).find((z) => z.herkunft === "wiederkehrend")!.betraege).toEqual(MONATE.map(() => 60_000));
  }, 60_000);

  it("Teilkorrektur einer Serienrechnung mindert ihren Betrag, wie gebucht", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await wartung({ nextDate: "2027-01-10", recurrence: "P1M", lines: [position("Wartung", 30_000), position("Hosting", 20_000)] as never });
    await rechnungen.runDueRecurring(uhr.heute, kleinunternehmerStand);
    const [r] = await sql`select id from invoices`;
    await rechnungen.finalizeInvoice(actor, r!.id as string, kleinunternehmerStand);
    const [l] = await sql`select id from invoice_lines where invoice_id = ${r!.id} and description = 'Hosting'`;
    const k = await rechnungen.createCorrection(actor, r!.id as string, uhr.heute, { kind: "lines", lineIds: [l!.id as string] } as never);
    await rechnungen.finalizeInvoice(actor, k.id, kleinunternehmerStand);
    await sql`update recurring_invoices set lines = lines - 1 where id = ${id}`;
    const [ist] = await sql`select sum(l.credit - l.debit)::int as s from journal_lines l where l.account = '8400'`;
    expect(ist!.s).toBe(30_000);
    expect((await vorschlag()).find((z) => z.herkunft === "wiederkehrend")!.betraege).toEqual(MONATE.map(() => 30_000));
  }, 60_000);

  it("alle zwei Jahre, Leistung nach dem Termin, Preis danach erhöht: Die gestellte Rechnung behält ihren Betrag", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await beleg("2026-01-05", 1_000, "Lagerbox");
    const { id } = await wartung({ nextDate: "2025-04-10", recurrence: "P2Y", servicePeriod: "laufend" });
    await rechnungen.runDueRecurring("2026-12-01", kleinunternehmerStand);
    for (const r of await sql`select id from invoices where status = 'draft'`) await rechnungen.finalizeInvoice(actor, r.id as string, kleinunternehmerStand);
    await sql`update recurring_invoices set lines = jsonb_set(lines, '{0,unitPrice}', '60000') where id = ${id}`;
    expect((await vorschlag()).find((z) => z.herkunft === "wiederkehrend")?.betraege.filter(Boolean)).toEqual([50_000]);
  }, 60_000);

  it("Rechnungsentwurf in Fremdwährung ohne Kurs: Bis dahin gilt der Betrag der Vorlage", async () => {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await wartung({ nextDate: "2027-01-10", recurrence: "P1M" });
    await rechnungen.runDueRecurring(uhr.heute, kleinunternehmerStand);
    const [r] = await sql`select id, contact_id from invoices`;
    await rechnungen.updateDraft(
      actor,
      r!.id as string,
      {
        ...{
          contactId: r!.contact_id as string,
          issueDate: "2027-01-10",
          serviceFrom: null,
          serviceTo: null,
          paymentTermDays: 14,
          format: "zugferd",
          note: "",
        },
        ...{ currency: "USD", lines: [position("Wartung", 60_000)] },
      } as never,
    );
    expect((await vorschlag()).find((z) => z.herkunft === "wiederkehrend")!.betraege[0]).toBe(50_000);
  }, 60_000);

  async function serie() {
    await reset({ rechtsform: "gmbh", versteuerung: "soll" });
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await wartung({ nextDate: "2027-01-10", recurrence: "P1M", lines: [position("Wartung", 30_000), position("Hosting", 20_000)] as never });
    await rechnungen.runDueRecurring(uhr.heute, kleinunternehmerStand);
    const [r] = await sql`select id, contact_id from invoices`;
    await rechnungen.finalizeInvoice(actor, r!.id as string, kleinunternehmerStand);
    const korrektur = async (fest: boolean) => {
      const [l] = await sql`select id from invoice_lines where invoice_id = ${r!.id} and description = 'Hosting'`;
      const k = await rechnungen.createCorrection(actor, r!.id as string, uhr.heute, { kind: "lines", lineIds: [l!.id as string] } as never);
      if (fest) await rechnungen.finalizeInvoice(actor, k.id, kleinunternehmerStand);
      return k.id;
    };
    const januar = async () => (await vorschlag()).find((z) => z.herkunft === "wiederkehrend")!.betraege[0];
    const teurer = () => sql`update recurring_invoices set lines = jsonb_set(lines, '{0,unitPrice}', '60000') where id = ${id}`;
    return { r: r!, korrektur, januar, teurer };
  }

  it("Rechnungsaustausch zum alten Preis, neuer Preis erst danach: Es zählt die neue Rechnung", async () => {
    const s = await serie();
    await rechnungen.cancelInvoice(actor, s.r.id as string, uhr.heute);
    const neu = await rechnungen.createDraft(actor, {
      ...{ contactId: s.r.contact_id as string, issueDate: uhr.heute, serviceFrom: null, serviceTo: null, paymentTermDays: 14, format: "zugferd", note: "" },
      ...{ replacesInvoiceId: s.r.id as string, lines: [position("Wartung", 30_000), position("Hosting", 20_000)] },
    } as never);
    await rechnungen.finalizeInvoice(actor, neu.id, kleinunternehmerStand);
    await s.teurer();
    expect(await s.januar()).toBe(50_000);
  }, 60_000);

  it("Korrektur nur im Entwurf mindert nicht", async () => {
    const s = await serie();
    await s.korrektur(false);
    await s.teurer();
    expect(await s.januar()).toBe(50_000);
  }, 60_000);

  it("Korrektur, danach Storno der Rechnung: Vorlage gilt", async () => {
    const s = await serie();
    await s.korrektur(true);
    await rechnungen.cancelInvoice(actor, s.r.id as string, uhr.heute);
    expect((await sql`select count(*)::int as n from invoices`)[0]!.n).toBe(4);
    await s.teurer();
    expect(await s.januar()).toBe(80_000);
  }, 60_000);
});
