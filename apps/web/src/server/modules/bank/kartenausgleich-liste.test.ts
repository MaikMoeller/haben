import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, firma, umgebung, type Umgebung } from "../auswertungen/test-korrektur-ausbuchung.ts";

/*
 * Der Text „Kreditkarte“ auf dem Bankkonto kann auch eine Gebühr zur Karte sein (#521): Ohne Gegenbuchung auf der Karte
 * bleibt das aus früheren Buchungen Gelernte in der Liste bestätigbar, wie es die Detailansicht vorschlägt.
 */

async function umsatz(u: Umgebung, betrag: number, datum: string, konto = u.kontoId, zweck = "Jahresgebühr Kreditkarte"): Promise<string> {
  u.zaehler += 1;
  const [import_] = await u.sql`
    insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
    values (${konto}, ${`gebuehr${u.zaehler}.csv`}, ${String(u.zaehler).padStart(64, "e")}, 'csv-zuordnung', 1, 0) returning id`;
  const [zeile] = await u.sql`
    insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
    values (${konto}, ${import_!.id}, ${datum}, ${betrag}, 'Musterbank', ${zweck}, ${`g${u.zaehler}`}) returning id`;
  return zeile!.id as string;
}

describe.skipIf(!testDatabaseUrl)("Gebühr zur Kreditkarte mit eigener Karte (Postgres, #521)", () => {
  const u = umgebung();

  it("lässt das Gelernte in der Liste bestätigen, wenn auf der Karte keine Gegenbuchung steht", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    await u.bank.createAccount(actor, { name: "Firmenkarte", purpose: "kreditkarte" });
    for (const datum of ["2026-01-02", "2026-02-02"]) {
      await u.bank.allocate(actor, { kind: "gebuehren", transactionId: await umsatz(u, -39_00, datum), amount: -39_00 });
    }
    const dritte = await umsatz(u, -39_00, "2026-03-02");

    expect((await u.bank.transactionDetail(dritte))?.direct).toMatchObject({ kind: "gebuehren" });
    expect(await u.bank.bestaetigeVorschlaege(actor, [dritte])).toBe(1);
  });

  it("mit Gegenbuchung auf der Karte geht das Paar dem Gelernten vor, auch in der Liste", async () => {
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "ist" });
    const karte = await u.bank.createAccount(actor, { name: "Firmenkarte", purpose: "kreditkarte" });
    for (const datum of ["2026-01-02", "2026-02-02"]) {
      await u.bank.allocate(actor, { kind: "gebuehren", transactionId: await umsatz(u, -39_00, datum), amount: -39_00 });
    }
    const dritte = await umsatz(u, -39_00, "2026-03-02");
    const eingang = await umsatz(u, 39_00, "2026-03-02", karte.id, "Ausgleich Kreditkarte");

    expect((await u.bank.transactionDetail(dritte))?.direct).toMatchObject({ kind: "geldtransit", counterpart: { id: eingang } });
    await expect(u.bank.bestaetigeVorschlaege(actor, [dritte])).rejects.toThrow(/keinen Vorschlag/);
  });

  it("ein Eingang auf einem zweiten Bankkonto ist keine Gegenbuchung: Das Gelernte bleibt in der Liste bestätigbar", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    await u.bank.createAccount(actor, { name: "Firmenkarte", purpose: "kreditkarte" });
    const zweit = await u.bank.createAccount(actor, { name: "Zweitkonto", iban: "DE02120300000000202051", purpose: "geschaeft" });
    for (const datum of ["2026-01-02", "2026-02-02"]) {
      await u.bank.allocate(actor, { kind: "gebuehren", transactionId: await umsatz(u, -39_00, datum), amount: -39_00 });
    }
    const dritte = await umsatz(u, -39_00, "2026-03-02");
    await umsatz(u, 39_00, "2026-03-02", zweit.id, "Erstattung: Ausgleich Kreditkarte");

    expect((await u.bank.transactionDetail(dritte))?.direct).toMatchObject({ kind: "gebuehren" });
    expect(await u.bank.bestaetigeVorschlaege(actor, [dritte])).toBe(1);
  });
});
