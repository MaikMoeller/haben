import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import {
  actor,
  type Art,
  erlaubt,
  firma,
  gebuchteAnteile,
  grenzeUndInvarianten,
  kleinsterRest,
  korrektur,
  korrekturEntwurf,
  rechnung,
  umgebung,
  umsatz,
} from "../auswertungen/test-korrektur-ausbuchung.ts";

/*
 * Rechnungskorrektur nach Skonto oder Forderungsausfall (#2121), Sonderfälle: Kleinunternehmer, Reverse Charge,
 * Fremdwährung, Wiedereingang, Rundung bei 7 %, Bruttopreise, Kasse, Skonto nach Korrekturen (#1398) und Altzeilen
 * ohne gespeicherte Anteile. Grenze auf den Cent und Invarianten: test-korrektur-ausbuchung.ts.
 */
describe.skipIf(!testDatabaseUrl)("Rechnungskorrektur nach Ausbuchung: Sonderfälle (Postgres)", () => {
  const u = umgebung();
  /** Nach der Aufhebung datiert: die Korrektur trifft nichts mehr, was ausgebucht ist */
  const spaeter: Art = { datum: "2026-11-20" };

  it("Kleinunternehmer (§ 19 UStG): Forderungsausfall zur Hälfte, Grenze auf den Cent", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist", kleinunternehmer: true });
    const art: Art = { taxTreatment: "kleinunternehmer" };
    const r = await rechnung(u, [{ netto: 10_001, satz: 0 }], art);
    await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-11-10", amount: 5_000 });
    expect(await grenzeUndInvarianten(u, r.id, 0, 10_001, art)).toBe(5_001);
  }, 180_000);

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "ist"],
  ] as const)(
    "Reverse Charge (§ 13b UStG), %s/%s: Skonto, Grenze auf den Cent",
    async (kontenrahmen, versteuerung) => {
      await firma(u, { kontenrahmen, versteuerung });
      const art: Art = { taxTreatment: "reverse_charge" };
      const r = await rechnung(u, [{ netto: 50_000, satz: 0 }], art);
      await u.bank.allocateWithRest(actor, { transactionId: await umsatz(u, 49_000), target: { kind: "invoice", invoiceId: r.id }, rest: "skonto" });
      expect(await grenzeUndInvarianten(u, r.id, 0, 50_000, art)).toBe(49_000);
    },
    180_000,
  );

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "soll"],
  ] as const)(
    "Fremdwährung USD, %s/%s: Teilzahlung und Forderungsausfall, jede erlaubte Korrektur lässt den Anteil stehen",
    async (kontenrahmen, versteuerung) => {
      await firma(u, { kontenrahmen, versteuerung });
      const art: Art = { currency: "USD", exchangeRate: "1,1737" };
      const r = await rechnung(u, [{ netto: 77_777, satz: 1900 }], art);
      const zahlung = Math.round(r.gross / 3);
      await u.bank.allocate(actor, { kind: "invoice", transactionId: await umsatz(u, zahlung), invoiceId: r.id, amount: zahlung });
      await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-11-10" });
      const c = await grenzeUndInvarianten(u, r.id, 1900, 77_777, art);
      expect(c).toBeGreaterThan(0);
      expect(c).toBeLessThan(77_777);
    },
    180_000,
  );

  it("Wiedereingang: aufgehobener Forderungsausfall und danach volle Zahlung, die volle Korrektur geht", async () => {
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll" });
    const r = await rechnung(u, [{ netto: 10_000, satz: 1900 }]);
    await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-10-10" });
    expect(await erlaubt(u, r.id, 1900, 1, spaeter)).toBe(false);
    const [w] = await u.sql`select id from write_offs where invoice_id = ${r.id}`;
    await u.bank.reverseWriteOff(actor, (w as { id: string }).id, "2026-11-12");
    await u.bank.allocate(actor, { kind: "invoice", transactionId: await umsatz(u, r.gross), invoiceId: r.id, amount: r.gross });
    // Vor der Aufhebung datiert, minderte sie, was im Oktober schon ausgebucht war
    expect(await erlaubt(u, r.id, 1900, 1)).toBe(false);
    expect(await grenzeUndInvarianten(u, r.id, 1900, 10_000, spaeter)).toBe(10_000);
  }, 180_000);

  it("Teilweiser Wiedereingang: Forderungsausfall aufgehoben, Teilzahlung, neuer Forderungsausfall über den Rest", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const r = await rechnung(u, [{ netto: 10_000, satz: 1900 }]);
    await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-10-10" });
    const [w] = await u.sql`select id from write_offs where invoice_id = ${r.id}`;
    await u.bank.reverseWriteOff(actor, (w as { id: string }).id, "2026-11-12");
    await u.bank.allocate(actor, { kind: "invoice", transactionId: await umsatz(u, 5_950), invoiceId: r.id, amount: 5_950 });
    await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-11-13" });
    const { amount, shares } = await gebuchteAnteile(u, r.id);
    expect(amount).toBe(5_950);
    const rest = kleinsterRest(shares.get(1900)!, 1900, amount);
    expect(await grenzeUndInvarianten(u, r.id, 1900, 10_000, spaeter)).toBe(10_000 - rest);
  }, 180_000);

  it("Rundung an der Cent-Grenze bei 7 %: 1,07 € Forderungsausfall lassen 1,07 € brutto stehen", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    // 10,07 € netto zu 7 %: 0,70 € Steuer. Forderungsausfall 1,07 € trägt 1,00 € netto und 0,07 € Steuer.
    const r = await rechnung(u, [{ netto: 1_007, satz: 700 }]);
    await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-11-10", amount: 107 });
    const rest = kleinsterRest((await gebuchteAnteile(u, r.id)).shares.get(700)!, 700, 107);
    expect(rest).toBe(100);
    expect(await grenzeUndInvarianten(u, r.id, 700, 1_007)).toBe(1_007 - rest);
  }, 180_000);

  it("Korrektur, die einen Satz erhöht und einen anderen mindert: der geminderte Satz wird geprüft", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const r = await rechnung(u, [
      { netto: 10_000, satz: 1900 },
      { netto: 10_000, satz: 700 },
    ]);
    await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-11-10" });
    // +5,00 € zu 19 %, −10,00 € zu 7 %: brutto −4,75 €, mindert 7 % unter den vollen Anteil
    const k = await korrekturEntwurf(u, r.id, [
      { netto: 500, satz: 1900 },
      { netto: -1_000, satz: 700 },
    ]);
    await expect(u.invoices.finalizeInvoice(actor, k.id, kleinunternehmerStand)).rejects.toThrow(/ausgebucht/);
  }, 60_000);

  it("Skonto nach Korrekturen in einem Zug (#1398), danach weitere Korrekturen bis an die Grenze", async () => {
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll", rechtsform: "gmbh" });
    const r = await rechnung(u, [
      { netto: 10_000, satz: 1900 },
      { netto: 10_000, satz: 700 },
    ]);
    const k1 = await korrektur(u, r.id, [{ netto: -4_000, satz: 1900 }]);
    // offen: 226,00 − 47,60 = 178,40 €; gezahlt 170,00 €, Rest 8,40 € Skonto nach dem Mix nach der Korrektur
    await u.bank.allocateWithRest(actor, {
      transactionId: await umsatz(u, 17_000),
      target: { kind: "invoice", invoiceId: r.id },
      rest: "skonto",
      korrekturen: [k1.id],
    });
    expect((await gebuchteAnteile(u, r.id)).amount).toBe(840);
    await grenzeUndInvarianten(u, r.id, 700, 10_000);
    await grenzeUndInvarianten(u, r.id, 1900, 6_000);
  }, 240_000);

  it("Skonto zu einer Bareinnahme: Meldung verweist auf das Kassenbuch, Grenze hält", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const r = await rechnung(u, [{ netto: 10_000, satz: 1900 }]);
    await u.bank.createCashInvoiceEntry(actor, { invoiceId: r.id, date: "2026-10-12", amount: 11_500, skonto: true, restBetrag: 400 }, "2026-11-20");
    const zuViel = await korrekturEntwurf(u, r.id, [{ netto: -10_000, satz: 1900 }]);
    await expect(u.invoices.finalizeInvoice(actor, zuViel.id, kleinunternehmerStand)).rejects.toThrow(/Kassenbuch/);
    await u.invoices.deleteDraft(actor, zuViel.id);
    const { shares, amount } = await gebuchteAnteile(u, r.id);
    expect(amount).toBe(400);
    expect(await grenzeUndInvarianten(u, r.id, 1900, 10_000)).toBe(10_000 - kleinsterRest(shares.get(1900)!, 1900, amount));
  }, 180_000);

  it("Bruttopreise: Forderungsausfall zur Hälfte, erlaubte Grenze lässt Anteil stehen", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const art: Art = { priceMode: "brutto" };
    const r = await rechnung(
      u,
      [
        { netto: 11_900, satz: 1900 },
        { netto: 5_350, satz: 700 },
      ],
      art,
    );
    await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-11-10", amount: 8_625 });
    const c7 = await grenzeUndInvarianten(u, r.id, 700, 5_350, art);
    expect(c7).toBeGreaterThan(0);
    expect(c7).toBeLessThan(5_350);
    await grenzeUndInvarianten(u, r.id, 1900, 11_900, art);
  }, 240_000);

  it("Zwei Teilausbuchungen (Skonto und Forderungsausfall) werden zusammengezählt", async () => {
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "ist" });
    const r = await rechnung(u, [{ netto: 20_000, satz: 1900 }]);
    await u.bank.writeOff(actor, { kind: "skonto", invoiceId: r.id, date: "2026-10-05", amount: 1_000 });
    await u.bank.allocateWithRest(actor, { transactionId: await umsatz(u, 10_000), target: { kind: "invoice", invoiceId: r.id }, rest: "forderungsausfall" });
    // ganz ausgebucht: 238,00 − 100,00 = 138,00 €
    const { amount, shares } = await gebuchteAnteile(u, r.id);
    expect(amount).toBe(13_800);
    expect(await grenzeUndInvarianten(u, r.id, 1900, 20_000)).toBe(20_000 - kleinsterRest(shares.get(1900)!, 1900, amount));
  }, 180_000);

  it("Altzeile ohne gespeicherte Anteile nach Verrechnung: Anteile nach dem Rest-Mix wie die Voranmeldung", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    // 100,00 € zu 19 % und 100,00 € zu 7 %; −60,00 € zu 19 % korrigiert und verrechnet. Rest 47,60 € + 107,00 € = 154,60 €.
    // Ein Forderungsausfall über 100,00 € aus der Zeit vor den gespeicherten Anteilen trägt nach dem Rest-Mix 69,21 €
    // brutto zu 7 %, nach dem Mix der ganzen Rechnung nur 47,35 €.
    const r = await rechnung(u, [
      { netto: 10_000, satz: 1900 },
      { netto: 10_000, satz: 700 },
    ]);
    const k1 = await korrektur(u, r.id, [{ netto: -6_000, satz: 1900 }]);
    await u.invoices.settleInvoices(actor, { invoiceId: r.id, counterInvoiceId: k1.id, amount: 7_140, date: "2026-11-05", note: "Gutschrift" });
    await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-11-10", amount: 10_000 });
    await u.sql.begin(async (tx) => {
      await tx`alter table write_offs disable trigger user`;
      await tx`update write_offs set tax_shares = null, tax_shares_invoice_id = null`;
      await tx`alter table write_offs enable trigger user`;
    });
    // −40,00 € zu 7 % lässt dort 64,20 € brutto stehen: unter dem Anteil nach dem Rest-Mix, über alle Sätze aber genug
    const zuViel = await korrekturEntwurf(u, r.id, [{ netto: -4_000, satz: 700 }]);
    await expect(u.invoices.finalizeInvoice(actor, zuViel.id, kleinunternehmerStand)).rejects.toThrow(/je Steuersatz/);
    await u.invoices.deleteDraft(actor, zuViel.id);
    expect(await korrektur(u, r.id, [{ netto: -3_500, satz: 700 }])).toMatchObject({ status: "final" });
  }, 60_000);

  it("je Satz brutto: Netto gleich dem Anteil reicht nicht, wenn sein Steueranteil 1 Cent mehr trägt", async () => {
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll" });
    // 100,00 € zu 19 % und 10,00 € zu 7 %; 2,78 € Forderungsausfall tragen zu 7 % 0,21 € netto und 0,02 € Steuer.
    // 0,21 € netto stehen lassen ergibt 0,01 € Steuer, brutto 0,22 € unter dem Anteil von 0,23 €; 0,22 € netto ergeben 0,24 €.
    const r = await rechnung(u, [
      { netto: 10_000, satz: 1900 },
      { netto: 1_000, satz: 700 },
    ]);
    await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-11-10", amount: 278 });
    expect((await gebuchteAnteile(u, r.id)).shares.get(700)).toEqual({ base: 21, tax: 2 });
    expect(await grenzeUndInvarianten(u, r.id, 700, 1_000)).toBe(978);
  }, 120_000);

  it("Anteile, die für eine andere Rechnung gespeichert sind, zählen nicht: Rest-Mix wie die Voranmeldung", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    // Wie die Altzeile, nur trägt die Zeile Anteile, die für die Korrektur gerechnet sind (fast alles zu 19 %); die
    // Voranmeldung nimmt dann den Rest-Mix
    const r = await rechnung(u, [
      { netto: 10_000, satz: 1900 },
      { netto: 10_000, satz: 700 },
    ]);
    const k1 = await korrektur(u, r.id, [{ netto: -6_000, satz: 1900 }]);
    await u.invoices.settleInvoices(actor, { invoiceId: r.id, counterInvoiceId: k1.id, amount: 7_140, date: "2026-11-05", note: "Gutschrift" });
    await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: r.id, date: "2026-11-10", amount: 10_000 });
    const fremd = JSON.stringify([
      { rate: 1900, base: 8_000, tax: 1_520 },
      { rate: 700, base: 449, tax: 31 },
    ]);
    await u.sql.begin(async (tx) => {
      await tx`alter table write_offs disable trigger user`;
      await tx`update write_offs set tax_shares = ${fremd}::jsonb, tax_shares_invoice_id = ${k1.id}`;
      await tx`alter table write_offs enable trigger user`;
    });
    const zuViel = await korrekturEntwurf(u, r.id, [{ netto: -4_000, satz: 700 }]);
    await expect(u.invoices.finalizeInvoice(actor, zuViel.id, kleinunternehmerStand)).rejects.toThrow(/je Steuersatz/);
  }, 60_000);
});
