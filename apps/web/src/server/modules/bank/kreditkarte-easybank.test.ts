import { EASYBANK_TEST_IBAN as IBAN, EASYBANK_TEST_UMSAETZE, easybankDatei, easybankUmsatz, type EasybankTestdatei } from "@haben/import/easybank-testdatei";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, firma, umgebung, type Umgebung } from "../auswertungen/test-korrektur-ausbuchung.ts";

/* Excel-Export der easybank-Kreditkarte (#3864): nur in eine Karte, nie ein neues Konto, die IBAN einmal nachtragbar */

const karte = (u: Umgebung, extra: Record<string, unknown> = { iban: IBAN }) =>
  u.bank.createAccount(actor, { name: "easybank Karte", purpose: "kreditkarte", ...extra });

const importieren = (u: Umgebung, konto: string | null = null, datei: EasybankTestdatei = {}) =>
  u.bank.importStatementFile(actor, { bytes: easybankDatei(datei), filename: "Umsätze.xlsx" }, konto);

/** Abbuchung vom Geschäftskonto mit der IBAN der Karte als Gegenkonto, wie aus dem Kontoauszug */
async function lastschrift(u: Umgebung, betrag: number, datum: string): Promise<string> {
  const [import_] = await u.sql`
    insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
    values (${u.kontoId}, 'giro.csv', ${"e".repeat(64)}, 'swan', 1, 0) returning id`;
  const [zeile] = await u.sql`
    insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, counterparty_iban, dedup_hash)
    values (${u.kontoId}, ${import_!.id}, ${datum}, ${betrag}, 'easybank', ${IBAN}, 'lastschrift') returning id`;
  return zeile!.id as string;
}

const konten = (u: Umgebung) => u.sql`select 1 from bank_accounts`;

describe.skipIf(!testDatabaseUrl)("easybank-Kreditkarte aus Excel (Postgres, #3864)", () => {
  const u = umgebung();

  it("landet über die IBAN in der Karte, mit dem Stand ohne Vormerkungen, und ein zweiter Import legt nichts doppelt an", async () => {
    const k = await karte(u);
    const erster = await importieren(u);
    expect(erster).toMatchObject({ accountId: k.id, added: 4, skipped: 0, warnings: ["1 vorgemerkter Umsatz wurde übersprungen."], gap: null });
    expect(await konten(u)).toHaveLength(2);
    const [imp] = await u.sql`select format, period_to::text as bis, opening_balance, closing_balance from bank_imports`;
    expect(imp).toEqual({ format: "easybank-xlsx", bis: "2026-12-23", opening_balance: null, closing_balance: -750_00 });
    expect(await importieren(u, k.id)).toMatchObject({ added: 0, skipped: 4 });
  });

  it("übernimmt einen vorgemerkten Umsatz erst, wenn er abgerechnet ist", async () => {
    await karte(u);
    await importieren(u);
    const abgerechnet = EASYBANK_TEST_UMSAETZE.map((t) => (t.status === "vorgemerkt" ? { ...t, status: "abgerechnet", buchungsdatum: "22.12.2026" } : t));
    expect(await importieren(u, null, { umsaetze: abgerechnet })).toMatchObject({ added: 1, skipped: 4 });
    expect(await u.sql`select 1 from bank_transactions`).toHaveLength(5);
  });

  it("legt ohne passende Karte kein Konto an und fragt nach der Karte", async () => {
    await expect(importieren(u)).rejects.toThrow("Keine Kreditkarte hat die IBAN DE18201306001000000001. Wähle die Karte, zu der die Datei gehört.");
    expect(await konten(u)).toHaveLength(1);
    expect(await u.sql`select 1 from bank_imports`).toHaveLength(0);
  });

  it("lehnt ein Konto ab, das keine Kreditkarte ist, gewählt wie über die IBAN gefunden", async () => {
    const giro = await u.bank.createAccount(actor, { name: "Zweitkonto", iban: IBAN });
    for (const wahl of [null, giro.id]) await expect(importieren(u, wahl)).rejects.toThrow(/Zweitkonto ist keine Kreditkarte/);
    expect(await u.sql`select 1 from bank_transactions`).toHaveLength(0);
  });

  it("gibt einer Karte ohne IBAN die IBAN der ersten Datei; danach lehnt sie eine andere ab", async () => {
    const k = await karte(u, {});
    const erster = await importieren(u, k.id);
    expect(erster).toMatchObject({ accountId: k.id, added: 4 });
    expect(erster.warnings).toContain(`Die IBAN ${IBAN} aus der Datei steht jetzt in der Karte easybank Karte und lässt sich nicht mehr ändern.`);
    const [konto] = await u.sql`select iban from bank_accounts where id = ${k.id}`;
    expect(konto).toEqual({ iban: IBAN });
    const fremd = "DE02120300000000202051";
    await expect(importieren(u, k.id, { felder: { IBAN: fremd } })).rejects.toThrow(`Die Datei gehört zum Konto ${fremd}, nicht zu easybank Karte.`);
    expect(await importieren(u)).toMatchObject({ accountId: k.id, added: 0, skipped: 4 });
  });

  // Beide lesen die Karte noch ohne IBAN; erst die gesperrte Zeile zeigt dem zweiten die IBAN des ersten
  it("lässt von zwei gleichzeitigen ersten Importen mit verschiedener IBAN nur einen zu", async () => {
    const k = await karte(u, {});
    let beide!: Promise<PromiseSettledResult<unknown>[]>;
    await u.sql.begin(async (sql) => {
      await sql`select 1 from bank_accounts where id = ${k.id} for update`;
      beide = Promise.allSettled([importieren(u, k.id), importieren(u, k.id, { felder: { IBAN: "DE02120300000000202051" } })]);
      await new Promise((fertig) => setTimeout(fertig, 1500));
    });
    expect((await beide).map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await u.sql`select 1 from bank_transactions`).toHaveLength(4);
  });

  // Die Beispieldatei aus dem Issue nennt eine IBAN mit falscher Prüfziffer: Sie wird gelesen, aber nicht übernommen
  it("übernimmt eine IBAN mit falscher Prüfziffer nicht und sagt das", async () => {
    const k = await karte(u, {});
    const falsch = "DE00201306001000000001";
    const ergebnis = await importieren(u, k.id, { felder: { IBAN: falsch } });
    expect(ergebnis.added).toBe(4);
    expect(ergebnis.warnings).toContain(
      `Die Prüfziffer der IBAN ${falsch} aus der Datei stimmt nicht. Haben hat sie nicht in die Karte easybank Karte übernommen.`,
    );
    const [konto] = await u.sql`select iban from bank_accounts where id = ${k.id}`;
    expect(konto).toEqual({ iban: null });
  });

  it("prüft eine gesetzte IBAN: andere Karte oder IBAN eines anderen Kontos lehnt Haben ab", async () => {
    const andere = await karte(u, { iban: "DE02120300000000202051" });
    await expect(importieren(u, andere.id)).rejects.toThrow(`Die Datei gehört zum Konto ${IBAN}, nicht zu easybank Karte.`);
    await karte(u, { name: "Richtige", iban: IBAN });
    const ohne = await karte(u, { name: "Ohne" });
    await expect(importieren(u, ohne.id)).rejects.toThrow(`Die Datei gehört zum Konto ${IBAN}, nicht zu Ohne.`);
    expect(await u.sql`select 1 from bank_transactions`).toHaveLength(0);
  });

  it("nimmt in eine Karte ohne IBAN keinen Girokontoauszug mit fremder IBAN", async () => {
    const k = await karte(u, {});
    const dkb = [
      '"Girokonto";"DE12 1203 0000 1234 5678 90"',
      '""',
      '"Kontostand vom 01.10.2026:";"100,00 €"',
      '""',
      '"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"',
      '"01.10.26";"01.10.26";"Gebucht";"Ich";"Laden";"Einkauf";"Ausgang";"";"-10,00";"";"";""',
    ].join("\n");
    await expect(u.bank.importStatementFile(actor, { bytes: new TextEncoder().encode(dkb), filename: "giro.csv" }, k.id)).rejects.toThrow(
      "Die Datei gehört zum Konto DE12120300001234567890, nicht zu easybank Karte.",
    );
  });

  it("trägt die IBAN einer Karte einmal nach; danach findet der Import sie", async () => {
    const k = await karte(u, {});
    const aendern = (iban: string, id = k.id) => u.bank.updateAccount(actor, { id, name: "easybank Karte", iban });
    await expect(aendern("DE89370400440532013000")).rejects.toThrow("Ein Konto mit dieser IBAN gibt es schon.");
    await expect(aendern(IBAN, u.kontoId)).rejects.toThrow(/nur an einer Kreditkarte ohne IBAN/);
    await aendern(IBAN);
    expect(await importieren(u)).toMatchObject({ accountId: k.id, added: 4 });
    await aendern("");
    await expect(aendern("DE02120300000000202051")).rejects.toThrow(/nur an einer Kreditkarte ohne IBAN/);
    const [konto] = await u.sql`select iban, purpose, ledger_index from bank_accounts where id = ${k.id}`;
    expect(konto).toEqual({ iban: IBAN, purpose: "kreditkarte", ledger_index: 1 });
    expect(u.bank.accountSettingsSchema.safeParse({ id: k.id, name: "x", iban: "DE38201306002000123456" }).success).toBe(false);
  });

  it("zeigt den Stand der Datei statt eines früher eingetragenen Anfangsbestands", async () => {
    const k = await karte(u);
    await u.bank.updateAccount(actor, { id: k.id, name: "easybank Karte", anfangsbestand: { stichtag: "2026-11-30", betrag: -100_00 } });
    await importieren(u);
    const konto = (await u.bank.listAccounts()).find((a) => a.id === k.id);
    expect(konto).toMatchObject({ lastImport: { closingBalance: -750_00 }, providerBalance: null, anfangsbestandMoeglich: false });
  });

  it("lässt zwei gleiche Zeilen derselben Datei von Hand als Dublette markieren", async () => {
    const { markiereManuelleDublette } = await import("./duplicate-review.ts");
    const k = await karte(u);
    expect(await importieren(u, null, { umsaetze: [easybankUmsatz(), easybankUmsatz()] })).toMatchObject({ added: 2 });
    const [erste, zweite] = await u.sql<{ id: string }[]>`select id from bank_transactions order by dedup_hash`;
    await markiereManuelleDublette(actor, { transactionId: erste!.id, originalId: zweite!.id, requestId: crypto.randomUUID() });
    expect((await u.bank.listAccounts()).find((a) => a.id === k.id)).toMatchObject({ openCount: 1 });
  });

  for (const fall of [
    { kontenrahmen: "SKR03", versteuerung: "soll", konto: "1361", transit: "1360", bank: "1200" },
    { kontenrahmen: "SKR04", versteuerung: "ist", konto: "1461", transit: "1460", bank: "1800" },
  ] as const) {
    it(`${fall.kontenrahmen}: paart die Lastschrift vom Girokonto über die IBAN der Karte als Geldtransit auf ${fall.konto}`, async () => {
      await firma(u, { kontenrahmen: fall.kontenrahmen, versteuerung: fall.versteuerung });
      await karte(u);
      await importieren(u);
      const [eingang] = await u.sql<{ id: string }[]>`select id from bank_transactions where amount = 30000`;
      const abbuchung = await lastschrift(u, -300_00, "2026-12-19");

      expect((await u.bank.transactionDetail(abbuchung))?.direct).toMatchObject({ kind: "geldtransit", counterpart: { id: eingang!.id } });
      await u.bank.allocateTransfer(actor, { transactionId: abbuchung, counterpartId: eingang!.id });
      const zeilen = await u.sql<{ account: string; debit: number; credit: number }[]>`
        select l.account, l.debit, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id
         where e.source_type = 'allocation' order by l.account, l.debit`;
      expect(zeilen).toEqual(
        [
          { account: fall.bank, debit: 0, credit: 300_00 },
          { account: fall.transit, debit: 0, credit: 300_00 },
          { account: fall.transit, debit: 300_00, credit: 0 },
          { account: fall.konto, debit: 300_00, credit: 0 },
        ].sort((a, b) => a.account.localeCompare(b.account) || a.debit - b.debit),
      );
    });
  }
});
