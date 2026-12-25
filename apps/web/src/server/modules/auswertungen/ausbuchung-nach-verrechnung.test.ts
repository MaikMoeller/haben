import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, firma, umgebung } from "./test-korrektur-ausbuchung.ts";
import { neuerSatz, NICHTS } from "./test-neuer-satz.ts";

/*
 * Skonto und Forderungsausfall nach einer Verrechnung, die den Mix geändert hat (#877, #3862): Bei Soll mindern sie nur ihren
 * eigenen Anteil, bei Ist lassen sie die Berichtigung früherer Zahlungen für die nächste Zahlung übrig, denn nur sie meldet
 * Umsatzsteuer. Voranmeldung, EÜR und Gesamtumsatz nennen dasselbe.
 */

describe.skipIf(!testDatabaseUrl)("Ausbuchung nach einer Verrechnung (Postgres, #3862)", () => {
  const u = umgebung();
  const { beleg, rechnung, korrektur, verrechne, zahle, kennzahlen, nichtFaellig, einnahmen, gesamtumsatz } = neuerSatz(u);

  /** 1.000,00 € zu 19 % und 100,00 € zu 7 %; die Korrektur nimmt die zweite Position zurück (#877) */
  async function ohneNeuenSatz(angaben?: { serviceFrom: string; serviceTo: string }): Promise<string> {
    const id = await beleg(
      [
        { netto: 100_000, satz: 1900 },
        { netto: 10_000, satz: 700 },
      ],
      "2026-09-01",
      undefined,
      angaben,
    );
    await zahle(id, 59_500, "2026-09-05");
    await verrechne(id, await beleg([{ netto: -10_000, satz: 700 }], "2026-09-10", id), 10_700);
    return id;
  }

  async function mitNeuemSatz(): Promise<string> {
    const id = await rechnung();
    await zahle(id, 59_500, "2026-09-05");
    await verrechne(id, await korrektur(id));
    return id;
  }

  /** Umsatzsteuer aus September und Oktober zusammen */
  async function gemeldet() {
    const monate = [await kennzahlen(9), await kennzahlen(10)];
    return {
      entgelt: monate.reduce((s, m) => s + m.kz81 + m.kz86, 0),
      ust: monate.reduce((s, m) => s + m.tax81 + m.tax86, 0),
    };
  }

  /** Skonto 7,02 € für sich, danach der Rest: Alles ist bezahlt */
  async function skontoDannRest(id: string, rest: number) {
    await u.bank.writeOff(actor, { kind: "skonto", invoiceId: id, date: "2026-10-05", amount: 702 });
    await zahle(id, rest - 59_500 - 702, "2026-10-06");
  }

  const FAELLE = [
    // 1.100,00 / 197,00 € minus Skonto 5,95 / 1,07 €
    { name: "neuer Satz 7 %", anlegen: mitNeuemSatz, rest: 129_700, entgelt: 109_405, ust: 19_593 },
    // 1.000,00 / 190,00 € minus Skonto 5,90 / 1,12 €
    { name: "ohne neuen Satz (#877)", anlegen: () => ohneNeuenSatz(), rest: 119_000, entgelt: 99_410, ust: 18_888 },
  ];

  it.each(FAELLE.flatMap((fall) => (["ist", "soll"] as const).map((versteuerung) => ({ ...fall, versteuerung }))))(
    "$versteuerung, $name: Skonto vor der Restzahlung mindert nur seinen Anteil",
    async ({ versteuerung, anlegen, rest, entgelt, ust }) => {
      await firma(u, { kontenrahmen: versteuerung === "ist" ? "SKR03" : "SKR04", versteuerung });
      await skontoDannRest(await anlegen(), rest);
      expect(await nichtFaellig()).toEqual({ 1900: 0, 700: 0 });
      expect(await gemeldet()).toEqual({ entgelt, ust });
      expect(await einnahmen()).toEqual({ einnahmenSteuerpflichtig: entgelt, vereinnahmteUst: ust });
      expect(await gesamtumsatz()).toBe(entgelt);
    },
    60_000,
  );

  it.each(["SKR03", "SKR04"] as const)(
    "%s/ist: auch mit Leistungsdatum, dann bucht der Anzahlungsplan die Umsatzsteuer",
    async (kontenrahmen) => {
      await firma(u, { kontenrahmen, versteuerung: "ist" });
      await skontoDannRest(await ohneNeuenSatz({ serviceFrom: "2026-08-01", serviceTo: "2026-08-31" }), 119_000);
      expect(await nichtFaellig()).toEqual({ 1900: 0, 700: 0 });
      expect(await gemeldet()).toEqual({ entgelt: 99_410, ust: 18_888 });
      expect(await einnahmen()).toEqual({ einnahmenSteuerpflichtig: 99_410, vereinnahmteUst: 18_888 });
    },
    60_000,
  );

  it.each([
    { fall: "ohne Leistungsdatum", angaben: undefined },
    { fall: "mit Leistungsdatum", angaben: { serviceFrom: "2026-08-01", serviceTo: "2026-08-31" } },
  ])(
    "Soll, $fall: Der Forderungsausfall des ganzen Rests trägt nur den Satz, der nach der Korrektur bleibt",
    async ({ angaben }) => {
      await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll" });
      const id = await ohneNeuenSatz(angaben);
      await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: id, date: "2026-11-05" });
      // Offen sind 1.190,00 € − 595,00 €; zu 7 % ist nach der Korrektur nichts mehr offen
      expect(await u.sql`select tax_shares from write_offs where invoice_id = ${id}`).toEqual([{ tax_shares: [{ rate: 1900, base: 50_000, tax: 9_500 }] }]);
      expect(await kennzahlen(11)).toEqual({ ...NICHTS, kz81: -50_000, tax81: -9_500 });
    },
    60_000,
  );

  it("Ist: das Skonto aufgehoben und der Rest ganz bezahlt ergibt die volle Umsatzsteuer", async () => {
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "ist" });
    const id = await mitNeuemSatz();
    await u.bank.writeOff(actor, { kind: "skonto", invoiceId: id, date: "2026-10-05", amount: 702 });
    const [skonto] = await u.sql<{ id: string }[]>`select id from write_offs where invoice_id = ${id}`;
    await u.bank.reverseWriteOff(actor, skonto!.id, "2026-10-06");
    await zahle(id, 129_700 - 59_500, "2026-10-07");
    expect(await nichtFaellig()).toEqual({ 1900: 0, 700: 0 });
    expect(await gemeldet()).toEqual({ entgelt: 110_000, ust: 19_700 });
    expect(await einnahmen()).toEqual({ einnahmenSteuerpflichtig: 110_000, vereinnahmteUst: 19_700 });
  }, 60_000);

  it("Ist: ein Skonto von früher hat die Berichtigung schon verbraucht; die EÜR bleibt bei der gebuchten Umsatzsteuer", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const id = await ohneNeuenSatz();
    const { bookWriteOff } = await import("../bank/write-offs.ts");
    const { openBooks } = await import("../buchhaltung/index.ts");
    const { withActor } = await import("../../db/actor.ts");
    // So buchte Haben das Skonto vor #3862: der Anteil am Erledigten (602,02 € von 1.190,00 €) ohne die gebuchte Teilzahlung
    const anteile = await gebuchteTeilzahlung(id);
    const berichtigt = [
      { rate: 1900, base: 50_590 - anteile.get(1900)!.base, tax: 9_612 - anteile.get(1900)!.tax },
      { rate: 700, base: -anteile.get(700)!.base, tax: -anteile.get(700)!.tax },
    ];
    expect(berichtigt.reduce((s, a) => s + a.base + a.tax, 0)).toBe(702);
    await withActor(actor, async (tx) =>
      bookWriteOff(tx, await openBooks(tx), { kind: "skonto", invoiceId: id, date: "2026-10-05", amount: 702 }, { taxShares: berichtigt }),
    );
    await zahle(id, 119_000 - 59_500 - 702, "2026-10-06");
    expect(await nichtFaellig()).toEqual({ 1900: 0, 700: 0 });
    const { entgelt, ust } = await gemeldet();
    expect(ust).not.toBe(18_888);
    expect(await einnahmen()).toEqual({ einnahmenSteuerpflichtig: entgelt, vereinnahmteUst: ust });
  }, 60_000);

  async function gebuchteTeilzahlung(id: string) {
    const [zahlung] = await u.sql<{ tax_shares: { rate: number; base: number; tax: number }[] }[]>`select tax_shares from allocations where invoice_id = ${id}`;
    return new Map(zahlung!.tax_shares.map((s) => [s.rate, s]));
  }

  it("Ist: nach einer aufgehobenen Verrechnung bleibt der Gesamtumsatz beim gebuchten Entgelt der Zahlung davor", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const id = await rechnung();
    const verrechnung = await verrechne(id, await korrektur(id));
    await zahle(id, 64_850, "2026-10-05");
    const { reverseInvoiceSettlement } = await import("../rechnungen/verrechnung.ts");
    await reverseInvoiceSettlement(actor, verrechnung, "2026-10-10", "Kunde will die 12,00 € erstattet");
    // 500,00 € zu 19 % und 50,00 € zu 7 %; über die volle Rechnung wären es 544,96 €
    expect(await gesamtumsatz()).toBe(55_000);
  }, 60_000);

  it.each(["SKR03", "SKR04"] as const)(
    "%s/soll: nach einer aufgehobenen Verrechnung mindert der Forderungsausfall nur seinen Anteil",
    async (kontenrahmen) => {
      await firma(u, { kontenrahmen, versteuerung: "soll" });
      const id = await rechnung();
      const korrekturId = await korrektur(id);
      const verrechnung = await verrechne(id, korrekturId);
      await zahle(id, 64_850, "2026-10-05");
      const { reverseInvoiceSettlement } = await import("../rechnungen/verrechnung.ts");
      await reverseInvoiceSettlement(actor, verrechnung, "2026-10-10", "Kunde will die 12,00 € erstattet");
      await zahle(korrekturId, -1_200, "2026-10-12");
      await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: id, date: "2026-11-05" });
      // Offen sind 1.309,00 € − 648,50 € = 660,50 €, die Rechnung hat nur 19 %: 660,50 / 1,19 = 555,04 €, Steuer 105,46 €
      expect(await kennzahlen(11)).toEqual({ ...NICHTS, kz81: -55_504, tax81: -10_546 });
    },
    60_000,
  );

  // Bei einer Anzahlung vor Leistung melden auch bei Soll die Zahlungen die Umsatzsteuer: Der Ausfall gleicht wie bei Ist alles
  // aus. Bezahlt sind 550,00 € zu 19 %; vom berichtigten Entgelt bleiben 450,00 € zu 19 % und 100,00 € zu 7 %.
  it("Soll, Anzahlung vor Leistung: der Forderungsausfall trägt, was vom berichtigten Entgelt noch fehlt", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const id = await rechnung({ variant: "abschlag", advanceType: "anzahlung" });
    await zahle(id, 65_450, "2026-09-05");
    await verrechne(id, await korrektur(id));
    await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: id, date: "2026-10-05" });
    const [ausfall] = await u.sql<{ taxShares: { rate: number }[] }[]>`select tax_shares as "taxShares" from write_offs`;
    expect(ausfall!.taxShares.toSorted((x, y) => y.rate - x.rate)).toEqual([
      { rate: 1900, base: 45_000, tax: 8_550 },
      { rate: 700, base: 10_000, tax: 700 },
    ]);
  }, 60_000);
});
