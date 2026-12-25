import { ACCOUNTS, type PaymentPlanRow } from "@haben/core";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, type Art, draftInput, firma, korrektur, umgebung, umsatz } from "../auswertungen/test-korrektur-ausbuchung.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** Betrag und Währung trennt ein geschütztes Leerzeichen (formatEuro) */
const ohneNbsp = (text: string | null | undefined) => (text ?? "").replace(/[\u00a0\u202f]/g, " ");

/* Berichtigter Abschlag (#3861), Fälle aus dem Review: Kostenstellen, Anteil nach § 35a EStG und Fortschritt des Zahlungsplans */
describe.skipIf(!testDatabaseUrl)("Schlussrechnung nach berichtigtem Abschlag, weitere Fälle (#3861, Postgres)", () => {
  const u = umgebung();
  const fest = (id: string) => u.invoices.finalizeInvoice(actor, id, kleinunternehmerStand);

  /** Abschlag, bezahlt und teils zurückgenommen, danach die Schlussrechnung mit Kostenstelle; Erlöse je Kostenstelle */
  async function erloeseNachSchluss(
    art: Art,
    artSchluss: Art,
    konto: string,
    [abschlag, minderung, leistung]: [number, number, number],
    satz: 1900 | 0,
    kost1: string,
  ) {
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const kost1Id = await createCostCenter(actor, { dimension: "kost1", code: kost1, name: "Projekt" });
    const zeile = (netto: number) => [{ netto, satz }];
    const a = await fest(
      (await u.invoices.createDraft(actor, { ...draftInput(u, zeile(abschlag), { ...art, datum: "2026-09-01" }), serviceFrom: null, variant: "abschlag" })).id,
    );
    await u.bank.allocate(actor, { kind: "invoice", transactionId: await umsatz(u, a.gross, "2026-09-05"), invoiceId: a.id, amount: a.gross });
    await korrektur(u, a.id, zeile(-minderung), { ...art, datum: "2026-09-10" });
    const input = draftInput(u, zeile(leistung), { ...artSchluss, datum: "2026-10-05" });
    await fest((await u.invoices.createDraft(actor, { ...input, lines: input.lines.map((l) => ({ ...l, kost1Id })), variant: "schluss", deducts: [a.id] })).id);
    const rows = await u.sql<{ kost1: string | null; betrag: number }[]>`
      select kost1, sum(credit - debit)::int as betrag from journal_lines where account = ${konto}
      group by kost1 having sum(credit - debit) <> 0 order by kost1`;
    return rows.map((r) => [r.kost1, r.betrag]);
  }

  it("Bilanz, Bruttopreise: die Kostenstelle trägt das Netto der ganzen Leistung", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform: "gmbh" });
    // Brutto 1.190,00 €, davon 238,00 € zurück; Leistung 3.570,00 € brutto = 3.000,00 € netto
    const art = { priceMode: "brutto" } as const;
    expect(await erloeseNachSchluss(art, art, ACCOUNTS.SKR03.erloese[1900], [119_000, 23_800, 357_000], 1900, "BRUTTO")).toEqual([["BRUTTO", 300_000]]);
  }, 60_000);

  it("Bilanz, Fremdwährung: jeder Teil der Leistung mit dem Kurs seiner Rechnung", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform: "gmbh" });
    const usd = (exchangeRate: string) => ({ taxTreatment: "reverse_charge", currency: "USD", exchangeRate }) as const;
    // Abschlag 1.100 − 220 = 880 USD zu 1,10 = 800,00 €; Schlussrechnung 3.300 − 880 = 2.420 USD zu 1,25 = 1.936,00 €
    expect(await erloeseNachSchluss(usd("1.1000"), usd("1.2500"), "8336", [110_000, 22_000, 330_000], 0, "USD")).toEqual([["USD", 273_600]]);
  }, 60_000);

  const arbeit = (datum: string, unitPrice: number) => ({
    ...draftInput(u, [], { datum }),
    lines: [{ description: "Montage", quantity: 1000, unit: "Psch." as const, unitPrice, taxRate: 1900 as const, arbeitskosten: true }],
  });

  it("§ 35a EStG: der Entwurf einer Korrektur mindert den Anteil des Abschlags nicht", async () => {
    const a = await fest((await u.invoices.createDraft(actor, { ...arbeit("2026-09-01", 100_000), serviceFrom: null, variant: "abschlag" })).id);
    await u.invoices.createDraft(actor, arbeit("2026-09-10", -20_000), { kind: "korrektur", correctsId: a.id });
    const s = await fest((await u.invoices.createDraft(actor, { ...arbeit("2026-10-05", 300_000), variant: "schluss", deducts: [a.id] })).id);
    // 1.000,00 € + 19 % = 1.190,00 € von 3.570,00 €
    expect(ohneNbsp(s.xml)).toContain("Davon entfallen 1.190,00 € auf die Abschlagsrechnungen und 2.380,00 € auf diese Rechnung.");
  }, 60_000);

  it("§ 35a EStG: besteht alles aus Arbeit, entfällt auf die Schlussrechnung genau ihr Rechnungsbetrag", async () => {
    // Abschlag 1.250,50 € + 237,60 €, davon 98,75 € netto zurück: Es bleiben 1.151,75 € + 218,83 € = 1.370,58 € von 5.950,00 €
    const a = await fest((await u.invoices.createDraft(actor, { ...arbeit("2026-09-01", 125_050), serviceFrom: null, variant: "abschlag" })).id);
    await fest((await u.invoices.createDraft(actor, arbeit("2026-09-10", -9_875), { kind: "korrektur", correctsId: a.id })).id);
    const s = await fest((await u.invoices.createDraft(actor, { ...arbeit("2026-10-05", 500_000), variant: "schluss", deducts: [a.id] })).id);
    expect(s.gross).toBe(457_942);
    expect(ohneNbsp(s.xml)).toContain("Davon entfallen 1.370,58 € auf die Abschlagsrechnungen und 4.579,42 € auf diese Rechnung.");
  }, 60_000);

  /** Auftrag über 3.570,00 € mit Zahlungsplan, Anzahlung 1.190,00 € bezahlt */
  async function angebotMitAnzahlung() {
    const { contactId, lines } = draftInput(u, [{ netto: 300_000, satz: 1900 }], {});
    const paymentPlan: PaymentPlanRow[] = [
      { label: "Anzahlung", share: { kind: "betrag", value: 100_000 }, due: "Auftragserteilung" },
      { label: "Schlussrechnung", share: { kind: "rest" }, due: "Abnahme" },
    ];
    const kopf = { issueDate: "2026-08-01", validUntil: "2026-12-31", serviceFrom: null, serviceTo: null, intro: "", note: "" };
    const entwurf = await u.invoices.createQuoteDraft(actor, { ...kopf, contactId, lines, paymentPlan });
    const angebot = await u.invoices.finalizeQuote(actor, entwurf.id);
    const abschlag = await fest((await u.invoices.abschlagFromPlan(actor, angebot.id, "2026-09-01", 0, null)).id);
    expect(abschlag.gross).toBe(119_000);
    const transactionId = await umsatz(u, 119_000, "2026-09-05");
    await u.bank.allocate(actor, { kind: "invoice", transactionId, invoiceId: abschlag.id, amount: 119_000 });
    return { angebot, abschlag };
  }

  it("Zahlungsplan: mit der Schlussrechnung zu 100 % abgerechnet, nicht darüber", async () => {
    const { angebot, abschlag } = await angebotMitAnzahlung();
    // 200,00 € netto zurückgenommen: Vom Abschlag bleiben 952,00 €, die Schlussrechnung lautet auf 3.570,00 − 952,00 = 2.618,00 €
    await korrektur(u, abschlag.id, [{ netto: -20_000, satz: 1900 }], { datum: "2026-09-10" });
    const schluss = await fest((await u.invoices.quoteToInvoice(actor, angebot.id, "2026-10-05", "schluss")).id);
    expect(schluss.gross).toBe(261_800);
    expect((await u.invoices.quotePlanOverview(angebot.id, "2026-10-05"))!.progress).toEqual({ billed: 357_000, total: 357_000, open: 0, percent: 10_000 });
  }, 60_000);

  it("Zahlungsplan: zählt einen ganz zurückgenommenen Abschlag neben der Rechnung über alles nicht mit", async () => {
    const { angebot, abschlag } = await angebotMitAnzahlung();
    await korrektur(u, abschlag.id, [{ netto: -100_000, satz: 1900 }], { datum: "2026-09-10" });
    const rechnung = await fest((await u.invoices.quoteToInvoice(actor, angebot.id, "2026-10-05")).id);
    expect(rechnung.gross).toBe(357_000);
    expect((await u.invoices.quotePlanOverview(angebot.id, "2026-10-05"))!.progress).toEqual({ billed: 357_000, total: 357_000, open: 0, percent: 10_000 });
  }, 60_000);

  it("Zahlungsplan: bleibt nach einer Minderung der Schlussrechnung zu 100 % abgerechnet", async () => {
    const { angebot } = await angebotMitAnzahlung();
    const schluss = await fest((await u.invoices.quoteToInvoice(actor, angebot.id, "2026-10-05", "schluss")).id);
    expect(schluss.gross).toBe(238_000);
    await korrektur(u, schluss.id, [{ netto: -20_000, satz: 1900 }], { datum: "2026-10-10" });
    // Nur am Abschlag zählt der Rest, denn nur ihn holt die Schlussrechnung nach; ihre eigene Minderung lässt nichts offen
    expect((await u.invoices.quotePlanOverview(angebot.id, "2026-10-10"))!.progress).toEqual({ billed: 357_000, total: 357_000, open: 0, percent: 10_000 });
  }, 60_000);
});
