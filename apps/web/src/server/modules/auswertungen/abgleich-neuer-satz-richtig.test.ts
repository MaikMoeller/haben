import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, draftInput, firma, umgebung, umsatz } from "./test-korrektur-ausbuchung.ts";
import { neuerSatz, NICHTS } from "./test-neuer-satz.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

/*
 * Alles mit dem neuen Satz gebucht: Der Abgleich hat nichts zu nennen, auch nach einer aufgehobenen Teilzahlung von vor der
 * Verrechnung, deren Gegenzeile den neuen Satz nicht trägt.
 */
describe.skipIf(!testDatabaseUrl)("Abgleich nennt richtig gebuchte Rechnungen (Postgres, #3862)", () => {
  const u = umgebung();
  const { beleg, rechnung, korrektur, verrechne, zahle, kennzahlen, nichtFaellig, genannt } = neuerSatz(u);

  async function hebeAuf(transactionId: string, datum: string) {
    const [z] = await u.sql<{ id: string }[]>`select id from allocations where transaction_id = ${transactionId} and reverses_id is null`;
    await u.bank.reverseAllocation(actor, z!.id, datum);
  }

  it("Soll: Forderungsausfall, während eine zweite Korrektur offen ist", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const id = await rechnung();
    const falschZugeordnet = await zahle(id, 30_000, "2026-09-05");
    await verrechne(id, await korrektur(id));
    await hebeAuf(falschZugeordnet, "2026-09-20");
    await beleg([{ netto: -20_000, satz: 1900 }], "2026-09-20", id);
    await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: id, date: "2026-10-05" });
    // 1.297,00 € − 238,00 € = 1.059,00 €: 800,00 € zu 19 % und 100,00 € zu 7 %, richtig gebucht
    expect(await kennzahlen(10)).toEqual({ kz81: -80_000, tax81: -15_200, kz86: -10_000, tax86: -700 });
    expect(await genannt()).toEqual([]);
  }, 60_000);

  it("Ist: Zahlung mit Skonto in einem Schritt", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    // Zahlung und Skonto haben dasselbe created_at, die zufällige ID entscheidet: bis zu zehn Versuche
    for (let versuch = 0; versuch < 10; versuch++) {
      const id = await rechnung();
      const transactionId = await zahle(id, 30_000, "2026-09-05");
      await verrechne(id, await korrektur(id));
      await hebeAuf(transactionId, "2026-09-20");
      await u.bank.allocate(actor, { kind: "invoice", transactionId, invoiceId: id, amount: 30_000 });
      const rest = await umsatz(u, 98_623, "2026-11-05");
      await u.bank.allocateWithRest(actor, { transactionId: rest, offen: 98_623, target: { kind: "invoice", invoiceId: id }, rest: "skonto" });
      expect(await nichtFaellig()).toEqual({ 1900: 0, 700: 0 });
      expect(await genannt(), `Versuch ${versuch}`).toEqual([]);
    }
  }, 180_000);

  it("Ist: Ersatzrechnung, deren Anzahlung auf der stornierten Rechnung steht", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const storniert = await rechnung();
    await zahle(storniert, 30_000, "2026-09-05");
    await u.invoices.cancelInvoice(actor, storniert, "2026-09-06");
    const positionen = [
      { netto: 100_000, satz: 1900 as const },
      { netto: 10_000, satz: 1900 as const },
    ];
    const draft = await u.invoices.createDraft(actor, {
      ...draftInput(u, positionen, { datum: "2026-09-07" }),
      serviceFrom: null,
      replacesInvoiceId: storniert,
    });
    const { id } = await u.invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    const falschZugeordnet = await zahle(id, 10_000, "2026-09-08");
    await verrechne(id, await korrektur(id));
    await hebeAuf(falschZugeordnet, "2026-09-20");
    await zahle(id, 99_700, "2026-10-05");
    // 300,00 € zu 19 % (252,10 / 47,90) standen schon im September; der Rest auf 1.000,00 / 190,00 und 100,00 / 7,00
    expect(await kennzahlen(10)).toEqual({ ...NICHTS, kz81: 100_000 - 25_210, tax81: 19_000 - 4_790, kz86: 10_000, tax86: 700 });
    expect(await nichtFaellig()).toEqual({ 1900: 0, 700: 0 });
    expect(await genannt()).toEqual([]);
  }, 60_000);
});
