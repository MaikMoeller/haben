import { type DirektKategorie, ERTRAG_ELTERN, type ErtragEltern } from "@haben/core";
import { parseDatevBuchungsstapel } from "@haben/import";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, firma, grundstand, ohneAbweichung, umgebung, umsatz } from "../auswertungen/test-korrektur-ausbuchung.ts";

/*
 * Direkt buchen einer Einnahme auf ein eigenes Erlöskonto (#1281): Voranmeldung und EÜR sind dieselben wie auf dem eingebauten Konto,
 * im DATEV-Stapel steht die eigene Nummer. Alle Daten sind erfunden.
 */
describe.skipIf(!testDatabaseUrl)("Direkt buchen auf ein eigenes Erlöskonto (Postgres, #1281)", () => {
  const u = umgebung();
  const FAELLE: { kategorie: DirektKategorie; steuersatz: number; eltern: ErtragEltern; SKR03: string; SKR04: string }[] = [
    { kategorie: "erloese", steuersatz: 1900, eltern: "erloese19", SKR03: "8410", SKR04: "4410" },
    { kategorie: "erloese", steuersatz: 700, eltern: "erloese7", SKR03: "8302", SKR04: "4302" },
    { kategorie: "steuerfrei", steuersatz: 0, eltern: "erloeseSteuerfrei", SKR03: "8110", SKR04: "4110" },
    { kategorie: "sonstigeErtraege", steuersatz: 1900, eltern: "sonstigeErtraege", SKR03: "8605", SKR04: "4831" },
  ];

  /** Alle Fälle buchen und wieder lesen, was gemeldet und exportiert wird */
  async function buchen(eigene: boolean) {
    const konten = await import("../eigene-konten/index.ts");
    for (const [i, { kategorie, steuersatz, eltern, ...nummer }] of FAELLE.entries()) {
      const amount = 107_00 + i;
      const steuerfrei = { exemption: { number: "21", letter: "a" }, serviceDate: "2026-10-01", fullPaymentAmount: amount };
      const ownAccountId = eigene
        ? await konten.createOwnAccount(actor, { account: nummer[u.kr], name: `Eigenes ${eltern}`, parentCategory: eltern })
        : undefined;
      await u.bank.allocate(actor, {
        kind: "kategorie",
        transactionId: await umsatz(u, amount),
        amount,
        kategorie: { kategorie, steuersatz, ownAccountId, ...(kategorie === "steuerfrei" ? steuerfrei : {}) },
      });
    }
    const { computeVatFigures } = await import("../umsatzsteuer/index.ts");
    const stapel = parseDatevBuchungsstapel((await u.reports.datevExport(2026)).bytes);
    await ohneAbweichung(u);
    return {
      voranmeldung: await computeVatFigures({ year: 2026, month: 10 }),
      euer: (await u.reports.euerForYear(2026)).einnahmen,
      stapel: stapel.bookings.map((b) => [b.amount, b.contraAccount, b.buKey] as const),
    };
  }

  it.each([
    { kontenrahmen: "SKR03", versteuerung: "ist" },
    { kontenrahmen: "SKR04", versteuerung: "soll" },
  ] as const)("$kontenrahmen, $versteuerung: nur die Kontonummer ist eine andere", async (variante) => {
    const einrichten = async () => {
      await firma(u, variante);
      await u.sql`update company set datev_berater_nr = '29098', datev_mandant_nr = '55003'`;
    };
    await einrichten();
    const ohne = await buchen(false);
    await grundstand(u);
    await einrichten();
    const mit = await buchen(true);
    const ohneKennungen = (wert: unknown) => JSON.parse(JSON.stringify(wert, (key, value) => (/Id$|^id$/.test(key) ? undefined : value)));
    expect(ohneKennungen(mit.voranmeldung)).toEqual(ohneKennungen(ohne.voranmeldung));
    expect(mit.euer).toEqual(ohne.euer);
    const kr = variante.kontenrahmen;
    const eigeneNummer = (konto: string) => FAELLE.find(({ eltern }) => ERTRAG_ELTERN[eltern][kr] === konto)?.[kr] ?? konto;
    expect(mit.stapel).toEqual(ohne.stapel.map(([betrag, konto, bu]) => [betrag, eigeneNummer(konto), bu]));
    expect(mit.stapel).not.toEqual(ohne.stapel);
  });

  // Das eigene Konto gibt es im neuen Kontenrahmen nicht: Die Gegenbuchung geht auf das Konto seiner Elternkategorie
  it("nach einem Wechsel des Kontenrahmens lässt sich die Buchung aufheben", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const { createOwnAccount } = await import("../eigene-konten/index.ts");
    const ownAccountId = await createOwnAccount(actor, { account: "8410", name: "Workshops", parentCategory: "erloese19" });
    const transactionId = await umsatz(u, 11_900, "2025-12-10");
    await u.bank.allocate(actor, { kind: "kategorie", transactionId, amount: 11_900, kategorie: { kategorie: "erloese", steuersatz: 1900, ownAccountId } });
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll" });
    const [allocation] = await u.sql<{ id: string }[]>`select id from allocations`;
    await u.bank.reverseAllocation(actor, allocation!.id, "2026-01-10");
    const zeilen = await u.sql`select l.account, l.debit::int, l.credit::int from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.reverses_id is not null order by l.account`;
    expect(zeilen).toEqual([
      { account: "1800", debit: 0, credit: 11_900 },
      { account: "3806", debit: 1_900, credit: 0 },
      { account: "4400", debit: 10_000, credit: 0 },
    ]);
  });
});
