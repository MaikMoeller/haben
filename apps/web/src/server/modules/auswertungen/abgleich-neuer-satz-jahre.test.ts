import { describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, firma, umgebung } from "./test-korrektur-ausbuchung.ts";
import { neuerSatz } from "./test-neuer-satz.ts";

/*
 * Eine Zahlung von vor #3862 (ohne den neuen Satz) im alten Jahr, der Ausgleich im nächsten: Das alte Jahr bleibt in der EÜR,
 * wie es gebucht ist, und der Abgleich nennt es weiter (§ 16 Abs. 1 UStG), wie die Altfälle aus #3820.
 */

const version = vi.hoisted(() => ({ alt: false }));

/** `version.alt`: rechnet wie vor #3862, ein Satz nur der Gegenrechnung fällt weg */
vi.mock("@haben/core", async (importOriginal) => {
  const core = await importOriginal<typeof import("@haben/core")>();
  const ohneSteueranteile: typeof core.ohneSteueranteile = (totals, weggenommen) =>
    core.ohneSteueranteile(totals, version.alt ? weggenommen.filter((s) => totals.taxes.some((t) => t.rate === s.rate)) : weggenommen);
  return { ...core, ohneSteueranteile };
});

describe.skipIf(!testDatabaseUrl)("Alte Zahlung ohne den neuen Steuersatz über den Jahreswechsel (Postgres, #3862)", () => {
  const u = umgebung();
  const { beleg, verrechne, zahle, kennzahlen, nichtFaellig, einnahmen, genannt } = neuerSatz(u);

  async function wieFrueher<T>(buchen: () => Promise<T>): Promise<T> {
    version.alt = true;
    try {
      return await buchen();
    } finally {
      version.alt = false;
    }
  }

  const LEISTUNG = { serviceFrom: "2025-08-15", serviceTo: "2025-08-15" };
  const ZWEI_POSITIONEN = [100_000, 10_000];

  /** Rechnung von 2025 zu 19 %, die letzte Position über 100,00 € auf 7 % berichtigt und verrechnet */
  async function verrechnet(positionen: number[], angaben?: typeof LEISTUNG) {
    const id = await beleg(
      positionen.map((netto) => ({ netto, satz: 1900 as const })),
      "2025-09-01",
      undefined,
      angaben,
    );
    const korrektur = await beleg(
      [
        { netto: -10_000, satz: 1900 },
        { netto: 10_000, satz: 700 },
      ],
      "2025-09-10",
      id,
    );
    return { id, verrechnung: await verrechne(id, korrektur, 1_200, "2025-09-15") };
  }

  const abschliessen = (jahr: number) => u.sql`insert into year_closings (year) values (${jahr})`;

  async function hinweise(jahr: number): Promise<string[]> {
    const { abgleichJahr } = await import("./abgleich.ts");
    return (await abgleichJahr(jahr, "2026-12-31")).hinweise.filter((h) => h.includes("erst in einem späteren Jahr berichtigt"));
  }

  /** Umsatzsteuer aller Voranmeldungen eines Jahres */
  async function umsatzsteuer(jahr: number): Promise<number> {
    let summe = 0;
    for (const monat of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
      const { tax81, tax86 } = await kennzahlen(monat, jahr);
      summe += tax81 + tax86;
    }
    return summe;
  }

  const ALT = [
    { zeitraum: "2025-10", posten: expect.stringMatching(/\(Zahlung nach der Verrechnung\): Entgelt zu 19 %$/), journal: 54_496, quelle: 50_000 },
    { zeitraum: "2025-10", posten: expect.stringMatching(/\(Zahlung nach der Verrechnung\): Entgelt zu 7 %$/), journal: 0, quelle: 5_000 },
  ];

  it.each([
    {
      kontenrahmen: "SKR03",
      fall: "zwei Positionen",
      positionen: ZWEI_POSITIONEN,
      haelfte: 64_850,
      euer: { einnahmenSteuerpflichtig: 54_496, vereinnahmteUst: 10_354 },
    },
    {
      kontenrahmen: "SKR04",
      fall: "zwei Positionen",
      positionen: ZWEI_POSITIONEN,
      haelfte: 64_850,
      euer: { einnahmenSteuerpflichtig: 54_496, vereinnahmteUst: 10_354 },
    },
    { kontenrahmen: "SKR03", fall: "ganz umgestellt", positionen: [10_000], haelfte: 5_350, euer: {} },
    { kontenrahmen: "SKR04", fall: "ganz umgestellt", positionen: [10_000], haelfte: 5_350, euer: {} },
  ] as const)(
    "$kontenrahmen/ist, $fall: Die Zahlung im neuen Jahr ändert die EÜR des alten nicht",
    async ({ kontenrahmen, positionen, haelfte, euer }) => {
      await firma(u, { kontenrahmen, versteuerung: "ist" });
      const { id } = await verrechnet([...positionen], LEISTUNG);
      await wieFrueher(() => zahle(id, haelfte, "2025-10-05"));
      expect(await einnahmen(2025)).toEqual(euer);
      const alt = await umsatzsteuer(2025);
      await zahle(id, haelfte, "2026-03-05");
      expect(await umsatzsteuer(2025)).toBe(alt);
      expect(await einnahmen(2025)).toEqual(euer);
      expect((await einnahmen(2026)).vereinnahmteUst).toBe(await umsatzsteuer(2026));
    },
    60_000,
  );

  it.each([
    { fall: "ohne", angaben: undefined },
    { fall: "mit", angaben: LEISTUNG },
  ])(
    "Soll, $fall Leistungsdatum: Die EÜR teilt die alte Zahlung auf, wie sie gebucht ist",
    async ({ angaben }) => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
      const { id } = await verrechnet(ZWEI_POSITIONEN, angaben);
      await wieFrueher(() => zahle(id, 50_000, "2025-10-05"));
      expect(await einnahmen(2025)).toEqual({ einnahmenSteuerpflichtig: 42_017, vereinnahmteUst: 7_983 });
    },
    60_000,
  );

  it.each([
    { fall: "ohne", angaben: undefined },
    { fall: "mit", angaben: LEISTUNG },
  ])(
    "Ist, $fall Leistungsdatum: Gleicht erst das neue Jahr aus, nennt der Abgleich das alte weiter",
    async ({ angaben }) => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
      const { id } = await verrechnet(ZWEI_POSITIONEN, angaben);
      await wieFrueher(() => zahle(id, 64_850, "2025-10-05"));
      await abschliessen(2025);
      expect(await genannt(2025)).toEqual(ALT);
      expect(await hinweise(2025)).toEqual([]);
      await zahle(id, 64_850, "2026-03-05");
      expect(await genannt(2025)).toEqual(ALT);
      expect(await hinweise(2025)).toEqual([expect.stringMatching(/^Rechnung .+ aus 2025 /)]);
      expect(await genannt(2026)).toEqual([]);
      expect(await hinweise(2026)).toEqual([]);
    },
    60_000,
  );

  it("Ist: Auch die Erstattung nach dem Storno im neuen Jahr nimmt dem alten den Fehler nicht", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const { id, verrechnung } = await verrechnet(ZWEI_POSITIONEN);
    await wieFrueher(() => zahle(id, 64_850, "2025-10-05"));
    await u.invoices.reverseInvoiceSettlement(actor, verrechnung, "2026-01-10", "Auftrag geplatzt");
    const storno = await u.invoices.cancelInvoice(actor, id, "2026-01-10");
    await zahle(storno.id, -64_850, "2026-01-12");
    expect(await genannt(2025)).toEqual(ALT);
    expect(await hinweise(2025)).toHaveLength(1);
    expect(await genannt(2026)).toEqual([]);
  }, 60_000);

  it("Ist: Bareinnahme im neuen Jahr storniert und neu erfasst: Das alte bleibt in der EÜR und im Abgleich", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const { id } = await verrechnet(ZWEI_POSITIONEN, LEISTUNG);
    const bar = (date: string) => u.bank.createCashInvoiceEntry(actor, { date, amount: 64_850, invoiceId: id }, "2026-12-25");
    const alte = await wieFrueher(() => bar("2025-10-05"));
    await abschliessen(2025);
    const euer = await einnahmen(2025);
    await u.bank.reverseCashEntry(actor, alte.id, "2026-12-25");
    await bar("2026-12-25");
    expect(await einnahmen(2025)).toEqual(euer);
    expect(await genannt(2025)).toEqual(ALT);
    expect(await hinweise(2025)).toHaveLength(1);
    expect(await genannt(2026)).toEqual([]);
  }, 60_000);

  it("Ist: Alte Zahlungen in zwei Jahren stehen je Jahr mit ihrem eigenen Fehler; eine dritte gleicht beide aus", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const { id } = await verrechnet(ZWEI_POSITIONEN);
    await wieFrueher(() => zahle(id, 40_000, "2025-10-05"));
    await wieFrueher(() => zahle(id, 40_000, "2026-02-05"));
    // 400,00 € von 1.297,00 €: 308,40 € zu 19 % und 30,84 € zu 7 %, gebucht 336,13 € zu 19 %
    expect((await genannt(2025)).map((z) => [z.zeitraum, z.journal, z.quelle])).toEqual([
      ["2025-10", 33_613, 30_840],
      ["2025-10", 0, 3_084],
    ]);
    // Zusammen 800,00 €: 616,81 € und 61,68 €
    expect((await genannt(2026)).map((z) => [z.zeitraum, z.journal, z.quelle])).toEqual([
      ["2026-02", 33_614, 61_681 - 30_840],
      ["2026-02", 0, 6_168 - 3_084],
    ]);
    await zahle(id, 49_700, "2026-03-05");
    expect(await genannt(2025)).toHaveLength(2);
    expect(await hinweise(2025)).toHaveLength(1);
    expect(await genannt(2026)).toEqual([]);
  }, 60_000);

  it("Ist: Gleicht ein Umsatz mit früherem Tag aus, bleibt das Jahr der alten Zahlung genannt", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const { id } = await verrechnet(ZWEI_POSITIONEN);
    await wieFrueher(() => zahle(id, 64_850, "2026-03-05"));
    await zahle(id, 64_850, "2025-11-05");
    expect(await kennzahlen(3)).toEqual({ kz81: 54_496, tax81: 10_354, kz86: 0, tax86: 0 });
    expect((await genannt(2026)).map((z) => [z.zeitraum, z.journal, z.quelle])).toEqual([
      ["2026-03", 54_496, 50_000],
      ["2026-03", 0, 5_000],
    ]);
    expect(await genannt(2025)).toEqual([]);
    expect([...(await hinweise(2025)), ...(await hinweise(2026))]).toEqual([]);
  }, 60_000);

  it("Ist: Hat ein früheres Jahr ausgeglichen, steht kein Hinweis auf ein späteres, auch nicht nach einer dort aufgehobenen Zahlung", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const { id } = await verrechnet(ZWEI_POSITIONEN);
    await wieFrueher(() => zahle(id, 30_000, "2026-02-05"));
    const transactionId = await wieFrueher(() => zahle(id, 20_000, "2027-02-05"));
    const [zuordnung] = await u.sql<{ id: string }[]>`select id from allocations where transaction_id = ${transactionId}`;
    await u.bank.reverseAllocation(actor, zuordnung!.id, "2027-02-05");
    await zahle(id, 99_700, "2025-11-05");
    expect(await genannt(2026)).toHaveLength(2);
    expect(await hinweise(2026)).toEqual([]);
    expect([...(await genannt(2025)), ...(await genannt(2027))]).toEqual([]);
  }, 60_000);

  it("Ist: Wird die ausgleichende Bareinnahme im nächsten Jahr storniert, fehlt der neue Satz dort", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const { id } = await verrechnet(ZWEI_POSITIONEN);
    await wieFrueher(() => zahle(id, 64_850, "2025-10-05"));
    const bar = await u.bank.createCashInvoiceEntry(actor, { date: "2025-11-05", amount: 64_850, invoiceId: id }, "2026-12-31");
    expect(await genannt(2025)).toEqual([]);
    await u.bank.reverseCashEntry(actor, bar.id, "2026-01-05");
    expect(await genannt(2025)).toEqual([]);
    // Gebucht war der Rest mit dem Ausgleich: 455,04 € zu 19 % und 100,00 € zu 7 %, sein eigener Anteil sind 500,00 € und 50,00 €
    expect((await genannt(2026)).map((z) => [z.zeitraum, z.journal, z.quelle])).toEqual([
      ["2026-01", -45_504, -50_000],
      ["2026-01", -10_000, -5_000],
    ]);
  }, 60_000);

  const UMSTELLUNG = [
    { netto: -10_000, satz: 1900 as const },
    { netto: 10_000, satz: 700 as const },
  ];
  const GROSSE_UMSTELLUNG = UMSTELLUNG.map((p) => ({ ...p, netto: p.netto * 3 }));

  it.each([
    {
      fall: "7 % erst mehr, dann per Saldo weniger",
      positionen: ZWEI_POSITIONEN,
      eins: UMSTELLUNG,
      zwei: [{ netto: -20_000, satz: 700 as const }],
      betraege: [1_200, 21_400],
    },
    {
      fall: "7 % erst weniger, dann per Saldo mehr",
      positionen: [100_000],
      eins: [{ netto: -1_000, satz: 700 as const }],
      zwei: GROSSE_UMSTELLUNG,
      betraege: [1_070, 3_600],
    },
  ])(
    "Ist: Zwei Korrekturen, $fall: die alte Zahlung danach ist genannt",
    async ({ positionen, eins, zwei, betraege }) => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
      const id = await beleg(
        positionen.map((netto) => ({ netto, satz: 1900 as const })),
        "2025-09-01",
      );
      await verrechne(id, await beleg(eins, "2025-09-10", id), betraege[0]!, "2025-09-15");
      await verrechne(id, await beleg(zwei, "2025-09-20", id), betraege[1]!, "2025-09-21");
      const transactionId = await wieFrueher(() => zahle(id, 60_000, "2025-10-05"));
      const alt = await genannt(2025);
      expect(alt.map((z) => z.zeitraum)).toEqual(["2025-10", "2025-10"]);
      // Neu gebucht meldet die Voranmeldung genau die Vergleichswerte
      const [zuordnung] = await u.sql<{ id: string }[]>`select id from allocations where transaction_id = ${transactionId}`;
      await u.bank.reverseAllocation(actor, zuordnung!.id, "2025-10-05");
      await u.bank.allocate(actor, { kind: "invoice", transactionId, invoiceId: id, amount: 60_000 });
      const { kz81, kz86 } = await kennzahlen(10, 2025);
      expect(alt.map((z) => z.quelle)).toEqual([kz81, kz86]);
      expect(await genannt(2025)).toEqual([]);
    },
    60_000,
  );

  it("Ist: Eine Teilerstattung im selben Jahr nimmt ihren Teil des Fehlers zurück", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const { id, verrechnung } = await verrechnet(ZWEI_POSITIONEN);
    await wieFrueher(() => zahle(id, 64_850, "2025-10-05"));
    await u.invoices.reverseInvoiceSettlement(actor, verrechnung, "2025-12-01", "Auftrag geplatzt");
    const storno = await u.invoices.cancelInvoice(actor, id, "2025-12-01");
    await zahle(storno.id, -32_425, "2025-12-05");
    const haelfte = [
      ["2025-10", 27_248, 25_000],
      ["2025-10", 0, 2_500],
    ];
    expect((await genannt(2025)).map((z) => [z.zeitraum, z.journal, z.quelle])).toEqual(haelfte);
    await zahle(storno.id, -32_425, "2026-01-05");
    expect((await genannt(2025)).map((z) => [z.zeitraum, z.journal, z.quelle])).toEqual(haelfte);
    expect(await hinweise(2025)).toHaveLength(1);
    expect(await genannt(2026)).toEqual([]);
  }, 60_000);

  it.each([
    { fall: "ohne", angaben: undefined },
    { fall: "mit", angaben: LEISTUNG },
  ])(
    "Ist, $fall Leistungsdatum: Ganz umgestellt und der Rest ausgefallen, danach die alte Zahlung neu zugeordnet: nichts zu nennen",
    async ({ angaben }) => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
      const { id } = await verrechnet([10_000], angaben);
      const transactionId = await wieFrueher(() => zahle(id, 5_350, "2025-10-05"));
      await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: id, date: "2025-11-05" });
      const [zuordnung] = await u.sql<{ id: string }[]>`select id from allocations where transaction_id = ${transactionId}`;
      await u.bank.reverseAllocation(actor, zuordnung!.id, "2025-10-05");
      await u.bank.allocate(actor, { kind: "invoice", transactionId, invoiceId: id, amount: 5_350 });
      expect(await kennzahlen(10, 2025)).toEqual({ kz81: 0, tax81: 0, kz86: 5_000, tax86: 350 });
      expect(await nichtFaellig()).toEqual({ 1900: 0, 700: 0 });
      expect(await genannt(2025)).toEqual([]);
    },
    60_000,
  );

  it.each([
    { kontenrahmen: "SKR03", fall: "ohne", angaben: undefined },
    { kontenrahmen: "SKR04", fall: "mit", angaben: LEISTUNG },
  ] as const)(
    "$kontenrahmen/ist, $fall Leistungsdatum: Nach einer alten Teilzahlung auf eine ganz umgestellte Rechnung lässt sich der Rest ausbuchen",
    async ({ kontenrahmen, angaben }) => {
      await firma(u, { kontenrahmen, versteuerung: "ist" });
      const { id } = await verrechnet([10_000], angaben);
      await wieFrueher(() => zahle(id, 5_350, "2025-10-05"));
      await abschliessen(2025);
      await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: id, date: "2026-11-05" });
      expect(await u.sql`select amount::int, tax_shares from write_offs where invoice_id = ${id}`).toEqual([
        { amount: 5_350, tax_shares: [{ rate: 700, base: 5_000, tax: 350 }] },
      ]);
      expect(await umsatzsteuer(2026)).toBe(0);
      expect(await genannt(2025)).toContainEqual(expect.objectContaining({ zeitraum: "2025-10", journal: 0, quelle: 5_000 }));
    },
    60_000,
  );
});
