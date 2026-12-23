import { describe, expect, it } from "vitest";
import { actor, gebuchteAnteile, korrektur, pruefeInvarianten, rechnung, umgebung } from "../auswertungen/test-korrektur-ausbuchung.ts";
import { testDatabaseUrl } from "../../test-db.ts";

/*
 * „Rest ausbuchen“ auf einen veralteten Rest: Die Rechnung schickt den Rest mit, den sie zeigt. Hat der sich inzwischen
 * geändert (zweiter Klick, zweiter Tab), bucht der Server nichts. Sonst minderte derselbe Teil Erlöse und Umsatzsteuer
 * zweimal, solange er in den neuen Rest passt.
 */
describe.skipIf(!testDatabaseUrl)("Ausbuchen mit dem angezeigten Rest (Postgres)", () => {
  const u = umgebung();
  const ausgebucht = async (id: string) => (await gebuchteAnteile(u, id)).amount;
  /** Bucht 20,00 € aus, wie das Formular mit dem Rest, den es zeigt */
  const teil = (invoiceId: string, ausbuchbar?: number, amount = 2_000) =>
    u.bank.writeOff(actor, u.bank.writeOffSchema.parse({ kind: "forderungsausfall", invoiceId, date: "2026-10-15", amount, ausbuchbar }));

  it("derselbe Teil noch einmal mit dem alten Rest: abgewiesen, mit dem neuen geht er", async () => {
    const r = await rechnung(u, [{ netto: 10_000, satz: 1900 }]);
    await teil(r.id, 11_900);
    await expect(teil(r.id, 11_900)).rejects.toThrow(/jetzt höchstens 99,00\s€, nicht 119,00\s€/);
    expect(await ausgebucht(r.id)).toBe(2_000);
    await teil(r.id, 9_900);
    expect(await ausgebucht(r.id)).toBe(4_000);
    await pruefeInvarianten(u, r.id);
  }, 60_000);

  it("zweimal gleichzeitig: gebucht wird einmal", async () => {
    const r = await rechnung(u, [{ netto: 10_000, satz: 1900 }]);
    const ergebnisse = await Promise.allSettled([teil(r.id, 11_900), teil(r.id, 11_900)]);
    expect(ergebnisse.map((e) => e.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await ausgebucht(r.id)).toBe(2_000);
  }, 60_000);

  it("der Rest ist inzwischen größer: abgewiesen, sonst bliebe ein Teil offen", async () => {
    const r = await rechnung(u, [{ netto: 10_000, satz: 1900 }]);
    await teil(r.id, 11_900);
    const [ausbuchung] = await u.sql<{ id: string }[]>`select id from write_offs where invoice_id = ${r.id}`;
    await u.bank.reverseWriteOff(actor, ausbuchung!.id, "2026-10-16");
    await expect(teil(r.id, 9_900, 9_900)).rejects.toThrow(/jetzt höchstens 119,00\s€, nicht 99,00\s€/);
    expect(await ausgebucht(r.id)).toBe(0);
  }, 60_000);

  it("mit offener Korrektur zählt der Rest nach ihr, den das Formular dann zeigt", async () => {
    const r = await rechnung(u, [{ netto: 10_000, satz: 1900 }]);
    await korrektur(u, r.id, [{ netto: -1_000, satz: 1900 }], { datum: "2026-09-10" });
    await expect(teil(r.id, 11_900)).rejects.toThrow(/jetzt höchstens 107,10\s€, nicht 119,00\s€/);
    await teil(r.id, 10_710);
    expect(await ausgebucht(r.id)).toBe(2_000);
  }, 60_000);

  it("ohne Angabe zählt wie bisher nur, ob der Betrag in den Rest passt", async () => {
    const r = await rechnung(u, [{ netto: 10_000, satz: 1900 }]);
    await teil(r.id);
    await teil(r.id);
    expect(await ausgebucht(r.id)).toBe(4_000);
  }, 60_000);
});
