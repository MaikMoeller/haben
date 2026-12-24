import { describe, expect, it } from "vitest";
import {
  type Art,
  actor,
  firma,
  gebuchteAnteile,
  korrektur,
  korrekturEntwurf,
  pruefeInvarianten,
  rechnung,
  umgebung,
  umsatz,
} from "../auswertungen/test-korrektur-ausbuchung.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { testDatabaseUrl } from "../../test-db.ts";

/*
 * TDD-Review zu #2360 (#2136): Ausbuchen nach offenen Korrekturen, Randfälle.
 */
describe.skipIf(!testDatabaseUrl)("Review #2360: Ausbuchen nach Korrektur, Randfälle (Postgres)", () => {
  const u = umgebung();

  it.each([["soll"], ["ist"]] as const)(
    "%s: teilweise verrechnete Korrektur, zwei Sätze: der Forderungsausfall verteilt sich auf den Rest je Satz nach der Korrektur",
    async (versteuerung) => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung });
      // 100,00 € zu 19 % und 100,00 € zu 7 % (226,00 €); Korrektur −50,00 € netto zu 19 % (−59,50 €), davon 23,80 € verrechnet
      const r = await rechnung(u, [
        { netto: 10_000, satz: 1900 },
        { netto: 10_000, satz: 700 },
      ]);
      const k = await korrektur(u, r.id, [{ netto: -5_000, satz: 1900 }], { datum: "2026-09-10" });
      await u.invoices.settleInvoices(actor, { invoiceId: r.id, counterInvoiceId: k.id, amount: 2_380, date: "2026-09-15", note: "Teil" });
      // offen 202,20 €, Korrektur offen −35,70 €: Stand nach der Korrektur 166,50 €
      expect((await u.bank.ausbuchbarerRest(r.id)).rest).toBe(16_650);
      await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-10-15" });
      const { amount, shares } = await gebuchteAnteile(u, r.id);
      expect(amount).toBe(16_650);
      // Rest je Satz nach der Korrektur: 50,00 € + 9,50 € zu 19 %, 100,00 € + 7,00 € zu 7 %
      expect(shares.get(1900)).toEqual({ base: 5_000, tax: 950 });
      expect(shares.get(700)).toEqual({ base: 10_000, tax: 700 });
      await pruefeInvarianten(u, r.id);
    },
    60_000,
  );

  it.each([["soll"], ["ist"]] as const)(
    "%s: Teilzahlung vor der Korrektur, zwei Sätze, danach Forderungsausfall: Invarianten halten",
    async (versteuerung) => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung });
      const r = await rechnung(u, [
        { netto: 10_000, satz: 1900 },
        { netto: 10_000, satz: 700 },
      ]);
      await u.bank.allocate(actor, { kind: "invoice", transactionId: await umsatz(u, 11_300, "2026-09-05"), invoiceId: r.id, amount: 11_300 });
      await korrektur(u, r.id, [{ netto: -5_000, satz: 1900 }], { datum: "2026-09-10" });
      // offen 113,00 €, Korrektur −59,50 €: 53,50 €
      expect((await u.bank.ausbuchbarerRest(r.id)).rest).toBe(5_350);
      await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-10-15" });
      expect((await gebuchteAnteile(u, r.id)).amount).toBe(5_350);
      await pruefeInvarianten(u, r.id);
    },
    60_000,
  );

  it.each([["soll"], ["ist"]] as const)(
    "%s: Teilzahlung vor einer Korrektur, die einen Satz ganz aufhebt, danach Forderungsausfall: Invarianten halten",
    async (versteuerung) => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung });
      const r = await rechnung(u, [
        { netto: 10_000, satz: 1900 },
        { netto: 10_000, satz: 700 },
      ]);
      await u.bank.allocate(actor, { kind: "invoice", transactionId: await umsatz(u, 11_300, "2026-09-05"), invoiceId: r.id, amount: 11_300 });
      await korrektur(u, r.id, [{ netto: -10_000, satz: 700 }], { datum: "2026-09-10" });
      // offen 113,00 €, Korrektur −107,00 €: 6,00 €
      expect((await u.bank.ausbuchbarerRest(r.id)).rest).toBe(600);
      await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-10-15" });
      expect((await gebuchteAnteile(u, r.id)).amount).toBe(600);
      await pruefeInvarianten(u, r.id);
    },
    60_000,
  );

  it.each([["festschreiben zuerst"], ["ausbuchen zuerst"]] as const)(
    "Rennen mit erzwungener Reihenfolge (%s): beide warten auf die Sperre der Rechnung",
    async (reihenfolge) => {
      const r = await rechnung(u, [{ netto: 10_000, satz: 1900 }]);
      const entwurf = await korrekturEntwurf(u, r.id, [{ netto: -1_000, satz: 1900 }], { datum: "2026-10-20" });
      const wartende = async () => {
        const [row] = await u.sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
        return row!.n;
      };
      const { beide } = await u.sql.begin(async (tx) => {
        await tx`select id from invoices where id = ${r.id} for update`;
        const fest = () => u.invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
        const aus = () => u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-10-15" });
        const erst = reihenfolge === "festschreiben zuerst" ? fest() : aus();
        await expect.poll(wartende, { timeout: 5000 }).toBe(1);
        const dann = reihenfolge === "festschreiben zuerst" ? aus() : fest();
        // Vor dem Commit: Die Ablehnung kann schon kommen, bevor der Test weiterläuft
        const beide = Promise.allSettled([erst, dann]);
        await expect.poll(wartende, { timeout: 5000 }).toBe(2);
        return { beide };
      });
      const [a, b] = await beide;
      const [f, w] = reihenfolge === "festschreiben zuerst" ? [a, b] : [b, a];
      expect(w.status).toBe("fulfilled");
      // Mit Grund: Auch eine Verklemmung lehnt ab, dann hätte das Festschreiben die Rechnung zu spät gesperrt
      if (reihenfolge === "festschreiben zuerst") expect(f.status).toBe("fulfilled");
      else expect(f).toMatchObject({ status: "rejected", reason: { message: expect.stringContaining("als Skonto oder Forderungsausfall ausgebucht") } });
      expect(await gebuchteAnteile(u, r.id).then((x) => x.amount)).toBe(reihenfolge === "festschreiben zuerst" ? 10_710 : 11_900);
      await pruefeInvarianten(u, r.id);
    },
    60_000,
  );

  it("Korrektur über dem offenen Rest (nach Teilzahlung): nichts mehr auszubuchen, auch nicht ein negativer Betrag", async () => {
    const r = await rechnung(u, [{ netto: 10_000, satz: 1900 }]);
    await u.bank.allocate(actor, { kind: "invoice", transactionId: await umsatz(u, 11_000, "2026-09-05"), invoiceId: r.id, amount: 11_000 });
    await korrektur(u, r.id, [{ netto: -1_000, satz: 1900 }], { datum: "2026-09-10" });
    // offen 9,00 €, Korrektur −11,90 €: nichts mehr auszubuchen
    expect((await u.bank.ausbuchbarerRest(r.id)).rest).toBe(0);
    await expect(u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-10-15" })).rejects.toThrow(/0,00/);
    expect((await gebuchteAnteile(u, r.id)).amount).toBe(0);
  }, 60_000);

  it.each([
    ["Kleinunternehmer", { taxTreatment: "kleinunternehmer" }, 0],
    ["Reverse Charge", { taxTreatment: "reverse_charge" }, 0],
    ["USD", { currency: "USD", exchangeRate: "1,1737" }, 1900],
  ] as const)(
    "%s: Korrektur, danach Forderungsausfall ohne Betrag bis auf den Stand nach der Korrektur",
    async (name, art, satz) => {
      await firma(u, { kontenrahmen: "SKR04", versteuerung: name === "Kleinunternehmer" ? "ist" : "soll", kleinunternehmer: name === "Kleinunternehmer" });
      const r = await rechnung(u, [{ netto: 10_000, satz }], art as Art);
      const k = await korrektur(u, r.id, [{ netto: -1_000, satz }], { ...(art as Art), datum: "2026-09-10" });
      await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-10-15" });
      expect((await gebuchteAnteile(u, r.id)).amount).toBe(r.gross + k.gross);
      await pruefeInvarianten(u, r.id, art as Art);
    },
    60_000,
  );

  it("Bareinnahme mit Skonto als ganzem Rest nach offener Korrektur: abgewiesen mit dem möglichen Betrag; die Kasse bietet das Skonto nicht an", async () => {
    const r = await rechnung(u, [
      { netto: 10_000, satz: 1900 },
      { netto: 10_000, satz: 700 },
    ]);
    await korrektur(u, r.id, [{ netto: -5_000, satz: 1900 }], { datum: "2026-09-10" });
    await u.bank.createCashEntry(actor, { kind: "einlage", date: "2026-10-01", amount: 50_000, text: "Wechselgeld" }, "2026-10-15");
    // 226,00 − 59,50 Korrektur = 166,50; bar 150,00: Ausbuchen ließen sich 16,50 €, nicht der ganze Rest von 76,00 €
    await expect(
      u.bank.createCashInvoiceEntry(actor, { invoiceId: r.id, date: "2026-10-03", amount: 15_000, text: "bar", skonto: true, restBetrag: 7_600 }, "2026-10-15"),
    ).rejects.toThrow(/16,50/);
    expect((await gebuchteAnteile(u, r.id)).amount).toBe(0);
    expect(await u.sql`select id from cash_entries where invoice_id = ${r.id}`).toHaveLength(0);
    expect((await u.bank.cashInvoiceCandidates()).find((c) => c.id === r.id)).toMatchObject({ offeneKorrektur: true });
  }, 60_000);

  it("Bareinnahme bei offener Korrektur, danach verrechnet: Nur der Rest wird Skonto", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const r = await rechnung(u, [
      { netto: 10_000, satz: 1900 },
      { netto: 10_000, satz: 700 },
    ]);
    const k = await korrektur(u, r.id, [{ netto: -5_000, satz: 1900 }], { datum: "2026-09-10" });
    await u.bank.createCashInvoiceEntry(actor, { invoiceId: r.id, date: "2026-10-03", amount: 15_000, text: "bar" }, "2026-10-15");
    await u.invoices.settleInvoices(actor, { invoiceId: r.id, counterInvoiceId: k.id, amount: 5_950, date: "2026-10-04", note: "Korrektur" });
    // 226,00 − 150,00 bar − 59,50 verrechnet
    await u.bank.writeOff(actor, { kind: "skonto", invoiceId: r.id, date: "2026-10-04" });
    expect((await gebuchteAnteile(u, r.id)).amount).toBe(1_650);
    expect((await u.bank.ausbuchbarerRest(r.id)).offen).toBe(0);
    await pruefeInvarianten(u, r.id);
  }, 60_000);

  it("Bankabgleich, Teilzahlung mit Forderungsausfall für den ganzen Rest nach offener Korrektur: abgewiesen mit dem möglichen Betrag", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const r = await rechnung(u, [
      { netto: 10_000, satz: 1900 },
      { netto: 10_000, satz: 700 },
    ]);
    await korrektur(u, r.id, [{ netto: -5_000, satz: 1900 }], { datum: "2026-09-10" });
    const transactionId = await umsatz(u, 15_000);
    await expect(u.bank.allocateWithRest(actor, { transactionId, target: { kind: "invoice", invoiceId: r.id }, rest: "forderungsausfall" })).rejects.toThrow(
      /16,50/,
    );
    expect((await gebuchteAnteile(u, r.id)).amount).toBe(0);
    expect(await u.sql`select id from allocations where transaction_id = ${transactionId}`).toHaveLength(0);
  }, 60_000);
});
