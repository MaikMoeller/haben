import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, firma, umgebung, type Umgebung } from "../auswertungen/test-korrektur-ausbuchung.ts";

/*
 * Ausgleich der Kreditkartenabrechnung als Geldtransit (#521): Abbuchung vom Geschäftskonto und Eingang auf der Karte
 * werden gepaart, obwohl keine Seite eine Gegen-IBAN nennt.
 */

async function umsatz(u: Umgebung, konto: string, betrag: number, zweck: string, datum = "2026-01-05"): Promise<string> {
  u.zaehler += 1;
  const [import_] = await u.sql`
    insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
    values (${konto}, ${`ausgleich${u.zaehler}.csv`}, ${String(u.zaehler).padStart(64, "d")}, 'csv-zuordnung', 1, 0) returning id`;
  const [zeile] = await u.sql`
    insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
    values (${konto}, ${import_!.id}, ${datum}, ${betrag}, '', ${zweck}, ${`a${u.zaehler}`}) returning id`;
  return zeile!.id as string;
}

const karte = (u: Umgebung, extra: Record<string, unknown> = {}) => u.bank.createAccount(actor, { name: "Firmenkarte", purpose: "kreditkarte", ...extra });

async function zeilen(u: Umgebung) {
  return u.sql<{ account: string; debit: number; credit: number }[]>`
    select l.account, l.debit, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id
     where e.source_type = 'allocation' order by l.account, l.debit`;
}

describe.skipIf(!testDatabaseUrl)("Kartenausgleich als Geldtransit (Postgres, #521)", () => {
  const u = umgebung();

  for (const fall of [
    {
      kontenrahmen: "SKR03",
      versteuerung: "soll",
      abrechnung: false,
      konto: "1361",
      transit: "1360",
      bank: "1200",
      abbuchung: "KREDITKARTENABRECHNUNG VISA -ABR. 499898XXXXXX1234",
    },
    {
      kontenrahmen: "SKR04",
      versteuerung: "ist",
      abrechnung: true,
      konto: "3610",
      transit: "1460",
      bank: "1800",
      abbuchung: "MASTERCARD Abrechnung ERIKA BEISPIEL",
    },
  ] as const) {
    it(`${fall.kontenrahmen}: schlägt das Paar von beiden Seiten vor und bucht es in einem Schritt`, async () => {
      await firma(u, { kontenrahmen: fall.kontenrahmen, versteuerung: fall.versteuerung });
      const k = await karte(u, { cardClearingAccount: fall.abrechnung });
      const ab = await umsatz(u, u.kontoId, -119_00, fall.abbuchung, "2026-01-07");
      const an = await umsatz(u, k.id, 119_00, "Ausgleich Kreditkarte gem. Abrechnung v. 22.12.");
      const gewinn = async () => (await u.reports.euerForYear(2026)).gewinn;
      const vorher = await gewinn();

      expect((await u.bank.transactionDetail(an))?.direct).toMatchObject({ kind: "geldtransit", counterpart: { id: ab } });
      expect((await u.bank.transactionDetail(ab))?.direct).toMatchObject({ kind: "geldtransit", counterpart: { id: an } });
      await u.bank.allocateTransfer(actor, { transactionId: an, counterpartId: ab });

      expect(await gewinn()).toBe(vorher);
      expect(await zeilen(u)).toEqual(
        [
          { account: fall.bank, debit: 0, credit: 119_00 },
          { account: fall.transit, debit: 0, credit: 119_00 },
          { account: fall.transit, debit: 119_00, credit: 0 },
          { account: fall.konto, debit: 119_00, credit: 0 },
        ].sort((a, b) => a.account.localeCompare(b.account) || a.debit - b.debit),
      );
    });
  }

  it("ohne passenden Text kein Vorschlag, aber die Wahl von Hand", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const k = await karte(u);
    const ab = await umsatz(u, u.kontoId, -50_00, "Lastschrift 4711");
    const an = await umsatz(u, k.id, 50_00, "Zahlung");
    const detail = await u.bank.transactionDetail(ab);
    expect(detail?.direct).toBeNull();
    expect(detail?.freieGegenbuchungen.map((g) => g.id)).toEqual([an]);
    await expect(u.bank.allocateTransfer(actor, { transactionId: ab, counterpartId: an })).rejects.toThrow(/Gegenkonto/);
    await u.bank.allocateTransfer(actor, { transactionId: ab, counterpartId: an, freeChoice: true });
    expect((await zeilen(u)).filter((z) => z.account === "1360")).toHaveLength(2);
  });

  it("mehr als fünf Tage auseinander lehnt der Server das Paar auch ohne freie Wahl ab", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const k = await karte(u);
    const ab = await umsatz(u, u.kontoId, -60_00, "Kreditkartenabrechnung", "2026-02-10");
    const an = await umsatz(u, k.id, 60_00, "Ausgleich Kreditkarte", "2026-01-05");
    await expect(u.bank.allocateTransfer(actor, { transactionId: ab, counterpartId: an })).rejects.toThrow(/Gegenkonto/);
    expect(await zeilen(u)).toEqual([]);
  });

  it("eine Gutschrift in gleicher Höhe ist kein Vorschlag, und zwischen zwei Bankkonten bleibt die freie Wahl gesperrt", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const k = await karte(u);
    const spar = await u.bank.createAccount(actor, { name: "Sparbuch", purpose: "ruecklage", iban: "DE02120300000000202051" });
    const ab = await umsatz(u, u.kontoId, -80_00, "Kreditkartenabrechnung");
    await umsatz(u, k.id, 80_00, "Erstattung Telefonladen");
    expect((await u.bank.transactionDetail(ab))?.direct).toBeNull();
    const fremd = await umsatz(u, spar.id, 80_00, "Kreditkarte");
    await expect(u.bank.allocateTransfer(actor, { transactionId: ab, counterpartId: fremd, freeChoice: true })).rejects.toThrow(/freie Wahl/);
  });
});
