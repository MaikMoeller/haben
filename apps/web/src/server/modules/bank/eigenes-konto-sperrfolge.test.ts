import { describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, firma, umgebung, umsatz } from "../auswertungen/test-korrektur-ausbuchung.ts";

/*
 * Buchungen im Bankabgleich gegen gleichzeitiges Archivieren eines eigenen Kontos (#3593): Beide schreiben ins Änderungsprotokoll.
 * Sperrte die Buchung das Konto erst, wenn sie es bucht, hielte sie das Protokoll schon und beide warteten aufeinander.
 */
describe.skipIf(!testDatabaseUrl)("Sperrfolge mit eigenem Konto (Postgres, #3593)", () => {
  const u = umgebung();

  const FAELLE = [
    { art: "Privat", account: "1801", parentCategory: "privatentnahmen", teil: (ownAccountId: string) => ({ kind: "privat", ownAccountId }) as const },
    {
      art: "Kategorie",
      account: "4926",
      parentCategory: "telefon",
      teil: (ownAccountId: string) => ({ kind: "kategorie", kategorie: { kategorie: "telefon", steuersatz: 0, ownAccountId } }) as const,
    },
  ] as const;

  const konto = async (account: string, parentCategory: string) =>
    (await import("../eigene-konten/index.ts")).createOwnAccount(actor, { account, name: "Beispiel", parentCategory } as never);

  /** Archiviert das Konto, während der Vorgang darauf wartet, und liefert dessen Ergebnis nach dem Commit */
  async function gegenArchivieren(id: string, vorgang: () => Promise<unknown>) {
    const { lauf } = await u.sql.begin(async (tx) => {
      await tx`select id from own_accounts where id = ${id} for update`;
      const lauf = Promise.allSettled([vorgang()]);
      await vi.waitFor(
        async () => {
          const warten = await u.sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
          expect(warten).toHaveLength(1);
        },
        { timeout: 10_000, interval: 20 },
      );
      await tx`update own_accounts set archived_at = now() where id = ${id}`;
      return { lauf };
    });
    return (await lauf)[0];
  }

  const abgelehnt = { status: "rejected", reason: { message: expect.stringContaining("Das eigene Konto ist archiviert.") } };

  it.each(FAELLE)("$art in einer Aufteilung: wartet auf das Archivieren und lehnt danach ab", async ({ account, parentCategory, teil }) => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const id = await konto(account, parentCategory);
    const transactionId = await umsatz(u, -10_00);
    const parts = [
      { kind: "gebuehren" as const, amount: -1_00 },
      { ...teil(id), amount: -9_00 },
    ];
    expect(await gegenArchivieren(id, () => u.bank.allocateSplit(actor, { transactionId, parts }))).toMatchObject(abgelehnt);
    expect(await u.sql`select id from allocations`).toHaveLength(0);
  });

  it.each(FAELLE)(
    "$art in einer Aufteilung aufheben: wartet und gelingt, auch wenn das Konto danach archiviert ist",
    async ({ account, parentCategory, teil }) => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
      const id = await konto(account, parentCategory);
      const parts = [
        { kind: "gebuehren" as const, amount: -1_00 },
        { ...teil(id), amount: -9_00 },
      ];
      await u.bank.allocateSplit(actor, { transactionId: await umsatz(u, -10_00), parts });
      const [zuordnung] = await u.sql<{ id: string }[]>`select id from allocations limit 1`;
      expect(await gegenArchivieren(id, () => u.bank.reverseAllocation(actor, zuordnung!.id, "2026-12-01"))).toMatchObject({ status: "fulfilled" });
      expect(await u.sql`select id from allocations where reverses_id is not null`).toHaveLength(2);
    },
  );

  it.each(FAELLE)("$art beim Bestätigen mehrerer Vorschläge: ebenso", async ({ account, parentCategory, teil }) => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const id = await konto(account, parentCategory);
    const von = (name: string, amount: number) => umsatz(u, amount, "2026-10-01", name);
    // Zweimal gebucht wird daraus ein gelernter Vorschlag
    for (const _ of [1, 2]) {
      await u.bank.allocate(actor, { kind: "gebuehren", transactionId: await von("Beispielbank", -1_00), amount: -1_00 });
      await u.bank.allocate(actor, { ...teil(id), transactionId: await von("Erika Beispiel", -9_00), amount: -9_00 });
    }
    const ids = [await von("Beispielbank", -1_00), await von("Erika Beispiel", -9_00)];
    expect(await gegenArchivieren(id, () => u.bank.bestaetigeVorschlaege(actor, ids))).toMatchObject(abgelehnt);
    expect(await u.sql`select id from allocations`).toHaveLength(4);
  });

  it("steuerfreie Einnahme direkt gebucht: ebenso", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const id = await konto("8101", "erloeseSteuerfrei");
    const transactionId = await umsatz(u, 50_00);
    const kategorie = {
      kategorie: "steuerfrei",
      steuersatz: 0,
      exemption: { number: "21" },
      serviceDate: "2026-09-30",
      fullPaymentAmount: 50_00,
      ownAccountId: id,
    };
    expect(await gegenArchivieren(id, () => u.bank.allocate(actor, { kind: "kategorie", transactionId, amount: 50_00, kategorie } as never))).toMatchObject(
      abgelehnt,
    );
    expect(await u.sql`select id from allocations`).toHaveLength(0);
  });
});
