import { ACCOUNTS } from "@haben/core";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, alteAusbuchung, firma, gebuchteAnteile, umgebung } from "./test-korrektur-ausbuchung.ts";
import { neuerSatz, NICHTS, type Angaben } from "./test-neuer-satz.ts";

/*
 * Skonto und Forderungsausfall nach einer Teilzahlung, solange eine Korrektur offen ist (#3906): Sie mindern nur ihren Anteil am
 * Rest nach der Korrektur (§ 17 Abs. 1 und Abs. 2 Nr. 1 UStG). Die Teilzahlung verteilte sich noch über die volle
 * Rechnung; diesen Unterschied trägt bei Ist die nächste Zahlung, denn nur sie meldet Umsatzsteuer.
 *
 * Rechnung über 1.000,00 € zu 19 % und 100,00 € zu 7 % netto (1.297,00 €), davon 595,00 € bezahlt, meist vor der Korrektur.
 */

const LEISTUNG = { serviceFrom: "2026-08-01", serviceTo: "2026-08-31" };
const TEILZAHLUNG = 59_500;

const ARTEN = (["SKR03", "SKR04"] as const).flatMap((kontenrahmen) =>
  (["ist", "soll"] as const).flatMap((versteuerung) =>
    [
      { leistungsdatum: "ohne Leistungsdatum", angaben: undefined },
      { leistungsdatum: "mit Leistungsdatum", angaben: LEISTUNG },
    ].map((fall) => ({ kontenrahmen, versteuerung, ...fall })),
  ),
);
const SOLL = ARTEN.filter((art) => art.versteuerung === "soll");
const IST = ARTEN.filter((art) => art.versteuerung === "ist");

describe.skipIf(!testDatabaseUrl)("Ausbuchung bei offener Korrektur (Postgres, #3906)", () => {
  const u = umgebung();
  const { beleg, verrechne, zahle, kennzahlen, nichtFaellig } = neuerSatz(u);

  /** Rechnung und offene Korrektur, die `netto` zu 7 % zurücknimmt; dazwischen die Teilzahlung */
  async function mitOffenerKorrektur({ netto, bezahlt = TEILZAHLUNG, angaben }: { netto: number; bezahlt?: number; angaben?: Angaben }) {
    const id = await beleg(
      [
        { netto: 100_000, satz: 1900 },
        { netto: 10_000, satz: 700 },
      ],
      "2026-09-01",
      undefined,
      angaben,
    );
    if (bezahlt) await zahle(id, bezahlt, "2026-09-05");
    return { id, korrekturId: await beleg([{ netto: -netto, satz: 700 }], "2026-09-10", id, { ...angaben, variant: undefined, advanceType: undefined }) };
  }

  const ausbuchen = (kind: "skonto" | "forderungsausfall", invoiceId: string, amount?: number, date = "2026-10-05") =>
    u.bank.writeOff(actor, { kind, invoiceId, date, amount });

  /** Voranmeldungen August bis November zusammen */
  async function gemeldet() {
    const summe = { ...NICHTS };
    for (const monat of [8, 9, 10, 11]) {
      const zahlen = await kennzahlen(monat);
      for (const kz of ["kz81", "tax81", "kz86", "tax86"] as const) summe[kz] += zahlen[kz];
    }
    return summe;
  }

  const anteile = async (id: string) => Object.fromEntries((await gebuchteAnteile(u, id)).shares);
  const LEER = { 1900: 0, 700: 0 };

  // 2 % von 1.243,50 €
  const SKONTO = 2_487;
  const NACH_SKONTO = { kz81: 98_000, tax81: 18_620, kz86: 4_900, tax86: 343 };

  it.each(ARTEN)(
    "$kontenrahmen/$versteuerung, $leistungsdatum: Skonto mindert nur seinen Anteil",
    async ({ kontenrahmen, versteuerung, angaben }) => {
      await firma(u, { kontenrahmen, versteuerung });
      const { id, korrekturId } = await mitOffenerKorrektur({ netto: 5_000, angaben });
      await ausbuchen("skonto", id, SKONTO);
      expect(await anteile(id)).toEqual({ 1900: { base: 2_000, tax: 380 }, 700: { base: 100, tax: 7 } });
      if (versteuerung === "soll") expect(await gemeldet()).toEqual(NACH_SKONTO);
      await verrechne(id, korrekturId, 5_350);
      await zahle(id, 124_350 - TEILZAHLUNG - SKONTO, "2026-10-08");
      expect(await gemeldet()).toEqual(NACH_SKONTO);
      expect(await nichtFaellig()).toEqual(LEER);
    },
    60_000,
  );

  it.each(ARTEN)(
    "$kontenrahmen/$versteuerung, $leistungsdatum: ohne Teilzahlung bleibt es bei denselben Beträgen",
    async ({ kontenrahmen, versteuerung, angaben }) => {
      await firma(u, { kontenrahmen, versteuerung });
      const { id, korrekturId } = await mitOffenerKorrektur({ netto: 5_000, bezahlt: 0, angaben });
      await ausbuchen("skonto", id, SKONTO);
      expect(await anteile(id)).toEqual({ 1900: { base: 2_000, tax: 380 }, 700: { base: 100, tax: 7 } });
      await verrechne(id, korrekturId, 5_350);
      await zahle(id, 124_350 - SKONTO, "2026-10-08");
      expect(await gemeldet()).toEqual(NACH_SKONTO);
      expect(await nichtFaellig()).toEqual(LEER);
    },
    60_000,
  );

  it.each(ARTEN)(
    "$kontenrahmen/$versteuerung, $leistungsdatum: Teilzahlung erst nach der Korrektur, Skonto mindert ebenso nur seinen Anteil",
    async ({ kontenrahmen, versteuerung, angaben }) => {
      await firma(u, { kontenrahmen, versteuerung });
      const { id, korrekturId } = await mitOffenerKorrektur({ netto: 5_000, bezahlt: 0, angaben });
      await zahle(id, TEILZAHLUNG, "2026-09-12");
      await ausbuchen("skonto", id, SKONTO);
      expect(await anteile(id)).toEqual({ 1900: { base: 2_000, tax: 380 }, 700: { base: 100, tax: 7 } });
      await verrechne(id, korrekturId, 5_350);
      await zahle(id, 124_350 - TEILZAHLUNG - SKONTO, "2026-10-08");
      expect(await gemeldet()).toEqual(NACH_SKONTO);
      expect(await nichtFaellig()).toEqual(LEER);
    },
    60_000,
  );

  it.each(ARTEN)(
    "$kontenrahmen/$versteuerung, $leistungsdatum: Der Kunde zieht die Korrektur selbst ab, verrechnet wird nichts",
    async ({ kontenrahmen, versteuerung, angaben }) => {
      await firma(u, { kontenrahmen, versteuerung });
      for (const { netto, brutto, skonto, erwartet } of [
        { netto: 5_000, brutto: 5_350, skonto: SKONTO, erwartet: NACH_SKONTO },
        { netto: 10_000, brutto: 10_700, skonto: 2_380, erwartet: { ...NICHTS, kz81: 98_000, tax81: 18_620 } },
      ]) {
        const vorher = await gemeldet();
        const { id, korrekturId } = await mitOffenerKorrektur({ netto, angaben });
        await ausbuchen("skonto", id, skonto);
        await zahle(id, 129_700 - TEILZAHLUNG - skonto, "2026-10-08");
        await zahle(korrekturId, -brutto, "2026-10-08");
        const nachher = await gemeldet();
        expect({
          kz81: nachher.kz81 - vorher.kz81,
          tax81: nachher.tax81 - vorher.tax81,
          kz86: nachher.kz86 - vorher.kz86,
          tax86: nachher.tax86 - vorher.tax86,
        }).toEqual(erwartet);
        expect(await nichtFaellig()).toEqual(LEER);
      }
    },
    60_000,
  );

  it.each(SOLL)(
    "$kontenrahmen/soll, $leistungsdatum: Der Forderungsausfall des ganzen Rests mindert jeden Satz anteilig",
    async ({ kontenrahmen, angaben }) => {
      await firma(u, { kontenrahmen, versteuerung: "soll" });
      const { id, korrekturId } = await mitOffenerKorrektur({ netto: 5_000, angaben });
      await ausbuchen("forderungsausfall", id);
      // Es bleibt die Steuer auf 595,00 €, verteilt wie 1.000,00 € zu 19 % und 50,00 € zu 7 %
      const erwartet = { kz81: 47_849, tax81: 9_092, kz86: 2_392, tax86: 167 };
      expect(await gemeldet()).toEqual(erwartet);
      await verrechne(id, korrekturId, 5_350);
      expect(await gemeldet()).toEqual(erwartet);
      expect(await nichtFaellig()).toEqual(LEER);
    },
    60_000,
  );

  it.each(SOLL)(
    "$kontenrahmen/soll, $leistungsdatum: Nimmt die Korrektur den Satz ganz zurück, mindert die Ausbuchung nur den anderen",
    async ({ kontenrahmen, angaben }) => {
      await firma(u, { kontenrahmen, versteuerung: "soll" });
      const { id, korrekturId } = await mitOffenerKorrektur({ netto: 10_000, angaben });
      await ausbuchen("skonto", id, 1_190);
      expect(await gemeldet()).toEqual({ ...NICHTS, kz81: 99_000, tax81: 18_810 });
      await ausbuchen("forderungsausfall", id, undefined, "2026-11-05");
      expect(await gemeldet()).toEqual({ ...NICHTS, kz81: 50_000, tax81: 9_500 });
      await verrechne(id, korrekturId, 10_700);
      expect(await gemeldet()).toEqual({ ...NICHTS, kz81: 50_000, tax81: 9_500 });
      expect(await nichtFaellig()).toEqual(LEER);
    },
    60_000,
  );

  it("Soll mit Leistungsdatum, ohne Teilzahlung: Nach dem Ausfall des ganzen Rests bleibt keine Umsatzsteuer", async () => {
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll" });
    const { id } = await mitOffenerKorrektur({ netto: 10_000, bezahlt: 0, angaben: LEISTUNG });
    await ausbuchen("forderungsausfall", id);
    expect(await gemeldet()).toEqual(NICHTS);
    expect(await nichtFaellig()).toEqual(LEER);
  }, 60_000);

  it.each(
    IST.flatMap((art) =>
      [
        { netto: 5_000, brutto: 5_350 },
        { netto: 10_000, brutto: 10_700 },
      ].map((korrektur) => ({ ...art, ...korrektur })),
    ),
  )(
    "$kontenrahmen/ist, $leistungsdatum, Korrektur über $netto ct: Die Ausbuchung des ganzen Rests räumt „Umsatzsteuer nicht fällig“",
    async ({ kontenrahmen, angaben, netto, brutto }) => {
      await firma(u, { kontenrahmen, versteuerung: "ist" });
      const { id, korrekturId } = await mitOffenerKorrektur({ netto, angaben });
      const teilzahlung = await gemeldet();
      await ausbuchen("skonto", id, 1_190);
      await ausbuchen("forderungsausfall", id, undefined, "2026-11-05");
      expect(await nichtFaellig()).toEqual(LEER);
      await verrechne(id, korrekturId, brutto);
      expect(await nichtFaellig()).toEqual(LEER);
      expect(await gemeldet()).toEqual(teilzahlung);
    },
    60_000,
  );

  it("Soll: Zwei Skonti nacheinander und eins davon aufgehoben mindern zusammen wie das verbliebene", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const { id } = await mitOffenerKorrektur({ netto: 5_000 });
    await ausbuchen("skonto", id, SKONTO);
    await ausbuchen("skonto", id, SKONTO, "2026-10-06");
    expect(await anteile(id)).toEqual({ 1900: { base: 4_000, tax: 760 }, 700: { base: 200, tax: 14 } });
    const [erstes] = await u.sql<{ id: string }[]>`select id from write_offs where invoice_id = ${id} order by date limit 1`;
    await u.bank.reverseWriteOff(actor, erstes!.id, "2026-10-07");
    expect(await gemeldet()).toEqual(NACH_SKONTO);
  }, 60_000);

  // Eine Anzahlung vor Leistung versteuern auch bei Soll die Zahlungen: Das Skonto lässt die Berichtigung wie bei Ist übrig
  it("Soll, Anzahlung vor Leistung: Nach Skonto und Restzahlung stimmt die Umsatzsteuer", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const angaben = { variant: "abschlag", advanceType: "anzahlung" } as const;
    const { id, korrekturId } = await mitOffenerKorrektur({ netto: 5_000, angaben });
    await ausbuchen("skonto", id, SKONTO);
    await verrechne(id, korrekturId, 5_350);
    await zahle(id, 124_350 - TEILZAHLUNG - SKONTO, "2026-10-08");
    expect(await gemeldet()).toEqual(NACH_SKONTO);
    expect(await nichtFaellig()).toEqual(LEER);
  }, 60_000);

  it.each([
    { stand: "offene", erloese: [60_000, 30_049, 3_798, 6_347], korrektur: [-2_196, -2_794], teilzahlung: 40_245, skonto: 1_843, saetze: [1900, 700] },
    // Beim korrigierten Satz lässt schon die Teilzahlung je KOST1 einen Rest, auch ohne Skonto (#3909)
    { stand: "verrechnete", erloese: [58_116, 36_240, 11_200, 5_712], korrektur: [-1_300, -2_356], teilzahlung: 37_176, skonto: 1_896, saetze: [1900] },
  ] as const)(
    "Ist, zwei KOST1, $stand Korrektur: „Umsatzsteuer nicht fällig“ steht auch je KOST1 auf null, auf den Cent",
    async ({ stand, erloese, korrektur, teilzahlung, skonto, saetze }) => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
      const { createCostCenter } = await import("../kostenstellen/index.ts");
      const code = stand.slice(0, 1).toUpperCase();
      const [a, b] = [
        await createCostCenter(actor, { dimension: "kost1", code: `${code}1`, name: "A" }),
        await createCostCenter(actor, { dimension: "kost1", code: `${code}2`, name: "B" }),
      ];
      const id = await beleg(
        [
          { netto: erloese[0], satz: 1900, kost1Id: a },
          { netto: erloese[1], satz: 1900, kost1Id: b },
          { netto: erloese[2], satz: 700, kost1Id: a },
          { netto: erloese[3], satz: 700, kost1Id: b },
        ],
        "2026-09-01",
      );
      const brutto = async (rechnungId: string) => (await u.sql<{ gross: number }[]>`select gross::int from invoices where id = ${rechnungId}`)[0]!.gross;
      await zahle(id, teilzahlung, "2026-09-05");
      const korrekturId = await beleg(
        [
          { netto: korrektur[0], satz: 700, kost1Id: a },
          { netto: korrektur[1], satz: 700, kost1Id: b },
        ],
        "2026-09-10",
        id,
      );
      const gemindert = await brutto(korrekturId);
      if (stand === "verrechnete") await verrechne(id, korrekturId, -gemindert);
      await ausbuchen("skonto", id, skonto);
      await zahle(id, (await brutto(id)) + (stand === "verrechnete" ? gemindert : 0) - teilzahlung - skonto, "2026-10-08");
      if (stand === "offene") await zahle(korrekturId, gemindert, "2026-10-08");
      const { ustNichtFaellig } = ACCOUNTS.SKR03;
      expect(
        await u.sql`select account, kost1, sum(credit - debit)::int as saldo from journal_lines
        where account in ${u.sql(saetze.map((satz) => ustNichtFaellig[satz]))} group by 1, 2 having sum(credit - debit) <> 0`,
      ).toEqual([]);
    },
    60_000,
  );

  // 2 % Skonto samt dem Unterschied der Teilzahlung zum Rest nach der Korrektur
  const MIT_UNTERSCHIED = [
    { rate: 1900, base: 3_974, tax: 756 },
    { rate: 700, base: -2_096, tax: -147 },
  ];

  it("Ist: Ein Skonto von früher bleibt, wie es gebucht ist; die letzte Zahlung räumt „Umsatzsteuer nicht fällig“", async () => {
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "ist" });
    const { id, korrekturId } = await mitOffenerKorrektur({ netto: 5_000 });
    await alteAusbuchung(id, MIT_UNTERSCHIED);
    await verrechne(id, korrekturId, 5_350);
    await zahle(id, 124_350 - TEILZAHLUNG - SKONTO, "2026-10-08");
    expect(await nichtFaellig()).toEqual(LEER);
    expect(await gemeldet()).toEqual({ kz81: 96_026, tax81: 18_244, kz86: 7_096, tax86: 497 });
  }, 60_000);

  it("Soll: Der Forderungsausfall des Rests gleicht den Fehler eines Skontos von früher aus", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const { id } = await mitOffenerKorrektur({ netto: 5_000 });
    await alteAusbuchung(id, MIT_UNTERSCHIED);
    await ausbuchen("forderungsausfall", id, undefined, "2026-11-05");
    expect(await gemeldet()).toEqual({ kz81: 47_849, tax81: 9_092, kz86: 2_392, tax86: 167 });
  }, 60_000);

  // Wie bis #3906 gebucht: Nahm die offene Korrektur 7 % ganz zurück, nennt der Anteil nur 19 %, ohne Zeile zu 7 %
  const NUR_19 = [{ rate: 1900, base: 2_000, tax: 380 }];

  it.each(ARTEN)(
    "$kontenrahmen/$versteuerung, $leistungsdatum: Ein zweites Skonto nach einem von früher ohne den zurückgenommenen Satz mindert nur 19 %",
    async ({ kontenrahmen, versteuerung, angaben }) => {
      await firma(u, { kontenrahmen, versteuerung });
      const { id, korrekturId } = await mitOffenerKorrektur({ netto: 10_000, bezahlt: 0, angaben });
      await alteAusbuchung(id, NUR_19);
      await ausbuchen("skonto", id, 2_380, "2026-10-06");
      expect(await anteile(id)).toEqual({ 1900: { base: 4_000, tax: 760 }, 700: { base: 0, tax: 0 } });
      await verrechne(id, korrekturId, 10_700);
      await zahle(id, 119_000 - 2 * 2_380, "2026-10-08");
      expect(await gemeldet()).toEqual({ ...NICHTS, kz81: 96_000, tax81: 18_240 });
      expect(await nichtFaellig()).toEqual(LEER);
    },
    60_000,
  );

  it.each(ARTEN)(
    "$kontenrahmen/$versteuerung, $leistungsdatum: Der Ausfall des Rests nach einem Skonto von früher ohne den zurückgenommenen Satz lässt nichts übrig",
    async ({ kontenrahmen, versteuerung, angaben }) => {
      await firma(u, { kontenrahmen, versteuerung });
      const { id, korrekturId } = await mitOffenerKorrektur({ netto: 10_000, bezahlt: 0, angaben });
      await alteAusbuchung(id, NUR_19);
      await ausbuchen("forderungsausfall", id, undefined, "2026-10-06");
      expect(await anteile(id)).toEqual({ 1900: { base: 100_000, tax: 19_000 }, 700: { base: 0, tax: 0 } });
      await verrechne(id, korrekturId, 10_700);
      expect(await gemeldet()).toEqual(NICHTS);
      expect(await nichtFaellig()).toEqual(LEER);
    },
    60_000,
  );

  it.each(ARTEN)(
    "$kontenrahmen/$versteuerung, $leistungsdatum: Ein Skonto von früher und die Zahlung danach aufheben und neu buchen berichtigt",
    async ({ kontenrahmen, versteuerung, angaben }) => {
      await firma(u, { kontenrahmen, versteuerung });
      const { id, korrekturId } = await mitOffenerKorrektur({ netto: 5_000, angaben });
      await alteAusbuchung(id, MIT_UNTERSCHIED);
      await verrechne(id, korrekturId, 5_350);
      const rest = 124_350 - TEILZAHLUNG - SKONTO;
      const transactionId = await zahle(id, rest, "2026-10-08");
      const [skonto] = await u.sql<{ id: string }[]>`select id from write_offs where invoice_id = ${id}`;
      const [zahlung] = await u.sql<{ id: string }[]>`select id from allocations where transaction_id = ${transactionId}`;
      await u.bank.reverseAllocation(actor, zahlung!.id, "2026-10-08");
      await u.bank.reverseWriteOff(actor, skonto!.id, "2026-10-20");
      await ausbuchen("skonto", id, SKONTO, "2026-10-20");
      await u.bank.allocate(actor, { kind: "invoice", transactionId, invoiceId: id, amount: rest });
      expect(await gemeldet()).toEqual(NACH_SKONTO);
      expect(await nichtFaellig()).toEqual(LEER);
    },
    60_000,
  );

  it("Soll mit Leistungsdatum, ohne Teilzahlung: Ein Ausfall von früher ohne den zurückgenommenen Satz wird neu gebucht richtig", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const { id } = await mitOffenerKorrektur({ netto: 10_000, bezahlt: 0, angaben: LEISTUNG });
    await alteAusbuchung(id, [{ rate: 1900, base: 100_000, tax: 19_000 }], { kind: "forderungsausfall" });
    expect(await gemeldet()).toEqual({ kz81: 8_250, tax81: 1_567, kz86: -9_175, tax86: -642 });
    const [ausfall] = await u.sql<{ id: string }[]>`select id from write_offs where invoice_id = ${id}`;
    await u.bank.reverseWriteOff(actor, ausfall!.id, "2026-10-20");
    await ausbuchen("forderungsausfall", id, undefined, "2026-10-20");
    expect(await gemeldet()).toEqual(NICHTS);
  }, 60_000);
});
