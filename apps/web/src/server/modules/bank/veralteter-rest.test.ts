import { beforeEach, describe, expect, it } from "vitest";
import { actor, rechnung, umgebung } from "../auswertungen/test-korrektur-ausbuchung.ts";
import { testDatabaseUrl } from "../../test-db.ts";
import { dkbCsv } from "./test-kontoauszug.ts";

/*
 * Buchen auf einen veralteten Rest (haben#3790): Das Panel der Bankseite schickt den offenen Betrag mit, den es zeigt. Hat sich
 * der inzwischen geändert (zweiter Klick, zweiter Tab), bucht der Server nichts. Alle Daten sind erfunden.
 */
describe.skipIf(!testDatabaseUrl)("Zuordnen mit dem angezeigten Rest (Postgres)", () => {
  const u = umgebung();
  let transactionId: string;

  beforeEach(async () => {
    await u.bank.importStatement(actor, dkbCsv([["15.10.26", "Nordwerk Software GmbH", "Abschlag", "100,00"]]), null);
    transactionId = (await u.sql<{ id: string }[]>`select id from bank_transactions`)[0]!.id;
  });

  const offen = async () => (await u.bank.transactionDetail(transactionId))?.transaction.open;
  const teil = (rest: number) => u.bank.allocate(actor, u.bank.allocationSchema.parse({ kind: "privat", transactionId, amount: 1_000, offen: rest }));

  it("derselbe Teil noch einmal mit dem alten Rest: abgewiesen, gebucht ist er einmal", async () => {
    await teil(10_000);
    await expect(teil(10_000)).rejects.toThrow(/offen sind jetzt 90,00\s€, nicht 100,00\s€/i);
    expect(await offen()).toBe(9_000);
    await teil(9_000);
    expect(await offen()).toBe(8_000);
  }, 60_000);

  it("zweimal gleichzeitig mit demselben Rest: gebucht wird einmal", async () => {
    const ergebnisse = await Promise.allSettled([teil(10_000), teil(10_000)]);
    expect(ergebnisse.map((e) => e.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await offen()).toBe(9_000);
  }, 60_000);

  it("Skonto mit dem alten Rest: abgewiesen, sonst würde mehr ausgebucht als angezeigt", async () => {
    const { id: invoiceId } = await rechnung(u, [{ netto: 10_000, satz: 1900 }]);
    const skonto = (rest: number) => u.bank.allocateWithRest(actor, { transactionId, target: { kind: "invoice", invoiceId }, rest: "skonto", offen: rest });
    await teil(10_000);
    await expect(skonto(10_000)).rejects.toThrow(/nicht 100,00/);
    expect(await u.sql`select id from write_offs`).toHaveLength(0);
    expect(await offen()).toBe(9_000);
    await skonto(9_000);
    expect(await u.sql`select amount from write_offs`).toMatchObject([{ amount: 2_900 }]);
  }, 60_000);

  it("Ausgang: Die Meldung nennt den Rest wie das Panel und die Liste, ohne Vorzeichen", async () => {
    await u.bank.importStatement(actor, { ...dkbCsv([["16.10.26", "Sparkasse", "Kontoführung", "-4,50"]]), filename: "gebuehr.csv" }, null);
    const [ausgang] = await u.sql<{ id: string }[]>`select id from bank_transactions where amount = -450`;
    const ausgangTeil = () => u.bank.allocate(actor, u.bank.allocationSchema.parse({ kind: "privat", transactionId: ausgang!.id, amount: -50, offen: -450 }));
    await ausgangTeil();
    await expect(ausgangTeil()).rejects.toThrow(/Offen sind jetzt 4,00\s€, nicht 4,50\s€/);
  }, 60_000);

  it("ohne Angabe zählt wie bisher nur, ob der Betrag in den Rest passt", async () => {
    const ohne = (amount: number) => u.bank.allocate(actor, { kind: "privat", transactionId, amount });
    await ohne(1_000);
    await ohne(1_000);
    expect(await offen()).toBe(8_000);
    await expect(ohne(8_001)).rejects.toThrow(/größer als der noch offene Teil/);
  }, 60_000);
});
