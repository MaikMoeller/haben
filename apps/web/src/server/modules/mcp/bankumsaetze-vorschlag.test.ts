import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, firma, rechnung, umgebung } from "../auswertungen/test-korrektur-ausbuchung.ts";

/*
 * Vorschläge, die sich nicht mit einem Klick bestätigen lassen (#3886): Der Text für den KI-Assistenten nennt dasselbe wie
 * die Detailansicht, sonst rät er zu einer falschen Buchung.
 */

interface Zeile {
  id: string;
  vorschlag: { text: string | null; partei: string | null; bestaetigbar: boolean } | null;
}

describe.skipIf(!testDatabaseUrl)("KI-Assistent: Vorschläge, die eine Angabe brauchen (Postgres, #3886)", () => {
  const u = umgebung();

  async function umsatz(amount: number, datum: string, zweck: string, name: string, konto = u.kontoId): Promise<string> {
    u.zaehler += 1;
    const [auszug] = await u.sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto}, ${`v${u.zaehler}.csv`}, ${String(u.zaehler).padStart(64, "e")}, 'csv-zuordnung', 1, 0) returning id`;
    const [zeile] = await u.sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
      values (${konto}, ${auszug!.id}, ${datum}, ${amount}, ${name}, ${zweck}, ${`v${u.zaehler}`}) returning id`;
    return zeile!.id as string;
  }

  async function vorschlag(id: string) {
    const { MCP_TOOLS, todayContext } = await import("./tools.ts");
    const tool = MCP_TOOLS.find((t) => t.name === "bankumsaetze_ohne_zuordnung")!;
    const konten = (await tool.run({ limit: 50, offset: 0 }, todayContext())) as { umsaetze: Zeile[] }[];
    return konten.flatMap((konto) => konto.umsaetze).find((zeile) => zeile.id === id)!.vorschlag;
  }

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "ist"],
  ] as const)("Kartenausgleich mit Gegenbuchung: nennt nicht die gelernte Gebühr (%s, %s-Versteuerung)", async (kontenrahmen, versteuerung) => {
    await firma(u, { kontenrahmen, versteuerung });
    const karte = await u.bank.createAccount(actor, { name: "Firmenkarte", purpose: "kreditkarte" });
    const gebuehr = (datum: string) => umsatz(-39_00, datum, "Jahresgebühr Kreditkarte", "Musterbank");
    for (const datum of ["2026-01-02", "2026-02-02"]) await u.bank.allocate(actor, { kind: "gebuehren", transactionId: await gebuehr(datum), amount: -39_00 });
    const dritte = await gebuehr("2026-03-02");
    // Ohne Gegenbuchung ist es die nächste Gebühr, mit ihr der Ausgleich der Karte
    expect(await vorschlag(dritte)).toMatchObject({ text: "Kontoführung und Bankgebühren", bestaetigbar: true });
    await umsatz(39_00, "2026-03-02", "Ausgleich Kreditkarte", "Musterbank", karte.id);
    expect((await u.bank.transactionDetail(dritte))?.direct).toMatchObject({ kind: "geldtransit" });
    expect(await vorschlag(dritte)).toEqual({ text: null, partei: null, bestaetigbar: false });
  });

  it("PayPal-Lastschrift mit Gegenbuchung im PayPal-Konto: nennt nicht die gelernte Kategorie", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const [paypal] = await u.sql`insert into bank_accounts (name, purpose, provider) values ('PayPal', 'zahlungsdienstleister', 'paypal') returning id`;
    const lastschrift = (datum: string) => umsatz(-39_00, datum, "PayPal Lastschrift", "PayPal Europe S.a.r.l.");
    for (const datum of ["2026-01-02", "2026-02-02"])
      await u.bank.allocate(actor, {
        kind: "kategorie",
        transactionId: await lastschrift(datum),
        amount: -39_00,
        kategorie: { kategorie: "software", steuersatz: 0 },
      });
    const dritte = await lastschrift("2026-03-02");
    await umsatz(39_00, "2026-03-02", "Bankgutschrift auf PayPal-Konto", "", paypal!.id as string);
    expect((await u.bank.transactionDetail(dritte))?.direct).toMatchObject({ kind: "geldtransit" });
    expect(await vorschlag(dritte)).toEqual({ text: null, partei: null, bestaetigbar: false });
  });

  it.each([
    ["SKR03", "ist", "4920"],
    ["SKR04", "soll", "6805"],
  ] as const)(
    "gelernte Aufladung: nennt die Art vor der Kategorie, denn sie hat keine Vorsteuer (%s, %s-Versteuerung)",
    async (kontenrahmen, versteuerung, konto) => {
      await firma(u, { kontenrahmen, versteuerung });
      const aufladung = (datum: string) => umsatz(-50_00, datum, "Guthaben", "Telefon Beispiel");
      for (const datum of ["2026-01-02", "2026-02-02"])
        await u.bank.allocate(actor, {
          kind: "aufladung",
          transactionId: await aufladung(datum),
          amount: -50_00,
          kategorie: { kategorie: "telefon", steuersatz: 0 },
        });
      expect(await vorschlag(await aufladung("2026-03-02"))).toEqual({ text: `Aufladung Guthaben: Telefon (${konto})`, partei: null, bestaetigbar: false });
    },
  );

  it("überzahlte Rechnung und USt-Zahlung vom Steuerkonto: nennt, worum es geht, aber nicht als bestätigbar", async () => {
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "ist" });
    const { number } = await rechnung(u, [{ netto: 100_000, satz: 1900 }]);
    const zuviel = await umsatz(1_200_00, "2026-09-20", `Rechnung ${number}`, "Nordwerk Software GmbH");
    const [steuerkonto] = await u.sql`insert into bank_accounts (name, iban, purpose) values ('Steuerkonto', 'DE02120300000000202051', 'steuer') returning id`;
    const ust = await umsatz(-500_00, "2026-10-10", "Umsatzsteuer 09/2026", "Finanzamt Regensburg", steuerkonto!.id as string);
    expect(await vorschlag(zuviel)).toEqual({ text: `Rechnung ${number}`, partei: "Nordwerk Software GmbH", bestaetigbar: false });
    expect(await vorschlag(ust)).toEqual({ text: "Umsatzsteuer-Voranmeldung (Zahlung oder Erstattung)", partei: null, bestaetigbar: false });
  });
});
