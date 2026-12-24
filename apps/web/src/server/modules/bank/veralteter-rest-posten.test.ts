import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { ACTOR, sperrtest } from "../../testdaten/test-banksperren.ts";

/*
 * „Rest ausbuchen“ mit einer Zahlung, deren Rechnung oder Beleg sich inzwischen geändert hat: Das Panel der Bankseite schickt den
 * Rest mit, den der Knopf nennt. Wäre jetzt ein anderer auszubuchen, bucht der Server nichts; sonst minderte er Erlöse und
 * Umsatzsteuer (§ 17 UStG) um einen Betrag, den niemand gesehen hat. Alle Daten sind erfunden.
 */
describe.skipIf(!testDatabaseUrl)("Ausbuchen mit dem angezeigten Rest des Postens (Postgres)", { timeout: 30_000 }, () => {
  let sql: postgres.Sql;
  let bank: typeof import("./index.ts");
  const { einrichten, zeile, kontoMit, gleichzeitig, festeRechnung, gebuchterBeleg, zuordnung } = sperrtest();

  beforeAll(async () => {
    ({ sql, bank } = await einrichten("SKR04", "soll"));
  }, 60_000);
  afterAll(() => sql?.end());

  type Ziel = { kind: "invoice"; invoiceId: string } | { kind: "document"; documentId: string };
  type Art = "skonto" | "forderungsausfall" | "skontoErhalten" | "kursdifferenz";
  const umsatz = async (amount: number) => (await kontoMit("fints", [zeile("2026-10-19", crypto.randomUUID(), amount)])).ids[0]!;
  const zahlen = async (ziel: Ziel, amount: number) => {
    const transactionId = await umsatz(amount);
    await bank.allocate(ACTOR, { transactionId, ...ziel, amount });
    return transactionId;
  };
  const aufheben = async (transactionId: string) => bank.reverseAllocation(ACTOR, await zuordnung(transactionId));
  const DOLLAR = { currency: "USD", exchangeRate: "1,25" };
  const inUsd = async (): Promise<Ziel> => ({ kind: "invoice", invoiceId: await festeRechnung(100_00, undefined, DOLLAR) });
  const belegInUsd = async (): Promise<Ziel> => ({ kind: "document", documentId: await gebuchterBeleg(DOLLAR) });

  /** Was mit dem Umsatz ausgebucht ist, als Ausbuchung oder als Teil „Kursdifferenz“ einer Aufteilung */
  const ausgebucht = async (transactionId: string) => {
    const zeilen = await sql<{ amount: number }[]>`
      select amount from write_offs where transaction_id = ${transactionId} and reverses_id is null
      union all select -amount from allocations where transaction_id = ${transactionId} and kind = 'kursdifferenz'`;
    return zeilen.map((z) => Number(z.amount));
  };
  const zugeordnet = async (transactionId: string) => (await sql`select id from allocations where transaction_id = ${transactionId}`).length;

  /** Offener Umsatz, was der Knopf zeigt, was sich anderswo ändert und was danach auszubuchen wäre */
  interface Fall {
    transactionId: string;
    target: Ziel;
    rest: Art;
    korrekturen?: string[];
    gezeigt: number;
    aendern: () => Promise<unknown>;
    jetzt: number;
  }

  /** Von 119,00 € sind 50,00 € gezahlt; die nächste Zahlung über 60,00 € lässt 9,00 € Rest. Ohne die erste sind es 59,00 €. */
  async function teilbezahlt(rest: Art, target: Ziel, vorzeichen: 1 | -1): Promise<Fall> {
    const erste = await zahlen(target, vorzeichen * 50_00);
    return {
      transactionId: await umsatz(vorzeichen * 60_00),
      target,
      rest,
      gezeigt: vorzeichen * 9_00,
      aendern: () => aufheben(erste),
      jetzt: vorzeichen * 59_00,
    };
  }

  /** 119,00 USD sind 95,20 €, davon 50,00 € gezahlt: Offen sind 45,20 €. */
  async function inDollar(
    zahlung: number,
    gezeigt: number,
    jetzt: number,
    aendern: (target: Ziel, erste: string) => Promise<unknown>,
    posten = inUsd,
  ): Promise<Fall> {
    const target = await posten();
    const erste = await zahlen(target, Math.sign(zahlung) * 50_00);
    return { transactionId: await umsatz(zahlung), target, rest: "kursdifferenz", gezeigt, jetzt, aendern: () => aendern(target, erste) };
  }

  /** Rechnung 119,00 €, Korrektur −23,80 €, 2 % Skonto = 1,90 €; erstattet jemand 10,00 € der Korrektur, wären es 11,90 €. */
  async function mitKorrektur(): Promise<Fall> {
    const invoiceId = await festeRechnung(100_00);
    const korrektur = await festeRechnung(-20_00, invoiceId);
    return {
      transactionId: await umsatz(93_30),
      target: { kind: "invoice", invoiceId },
      rest: "skonto",
      korrekturen: [korrektur],
      gezeigt: 1_90,
      aendern: () => zahlen({ kind: "invoice", invoiceId: korrektur }, -10_00),
      jetzt: 11_90,
    };
  }

  /** Wie `mitKorrektur`, aber umgekehrt: 10,00 € sind schon erstattet, und die Erstattung wird aufgehoben. Aus 11,90 € werden 1,90 €. */
  async function mitErstattung(): Promise<Fall> {
    const fall = await mitKorrektur();
    const erstattung = await zahlen({ kind: "invoice", invoiceId: fall.korrekturen![0]! }, -10_00);
    return { ...fall, gezeigt: fall.jetzt, jetzt: fall.gezeigt, aendern: () => aufheben(erstattung) };
  }

  const buchen = ({ transactionId, target, rest, korrekturen }: Fall, restBetrag: number, bezug?: { reassignsId: string; restReassignsId?: string }) =>
    bank.allocateWithRest(ACTOR, bank.restSchema.parse({ transactionId, target, rest, korrekturen, restBetrag, ...bezug }));
  const euro = (cents: number) => `${(Math.abs(cents) / 100).toFixed(2).replace(".", ",")}\\s€`;

  it.each<[string, () => Promise<Fall>]>([
    ["Skonto auf eine Rechnung", async () => teilbezahlt("skonto", { kind: "invoice", invoiceId: await festeRechnung(100_00) }, 1)],
    ["Forderungsausfall", async () => teilbezahlt("forderungsausfall", { kind: "invoice", invoiceId: await festeRechnung(100_00) }, 1)],
    ["Skonto erhalten auf einen Beleg", async () => teilbezahlt("skontoErhalten", { kind: "document", documentId: await gebuchterBeleg() }, -1)],
    ["Skonto nach einer Korrektur", mitKorrektur],
    ["Kursdifferenz, weniger gezahlt als offen", () => inDollar(40_00, 5_20, 55_20, (_, erste) => aufheben(erste))],
    ["Kursdifferenz, mehr gezahlt als offen", () => inDollar(50_00, -4_80, -9_80, (target) => zahlen(target, 5_00))],
  ])("%s: mit dem alten Rest abgewiesen, mit dem neuen gebucht", async (_, vorbereiten) => {
    const fall = await vorbereiten();
    await fall.aendern();
    await expect(buchen(fall, fall.gezeigt)).rejects.toThrow(new RegExp(`Auszubuchen wären jetzt ${euro(fall.jetzt)}, nicht ${euro(fall.gezeigt)}`));
    expect(await ausgebucht(fall.transactionId)).toEqual([]);
    expect(await zugeordnet(fall.transactionId)).toBe(0);
    await buchen(fall, fall.jetzt);
    expect(await ausgebucht(fall.transactionId)).toEqual([fall.jetzt]);
  });

  it("nennt die Beträge mit Vorzeichen, wenn aus zu wenig gezahlt gleich viel zu viel geworden ist", async () => {
    const fall = await inDollar(40_20, 5_00, -5_00, (target) => zahlen(target, 10_00));
    await fall.aendern();
    await expect(buchen(fall, fall.gezeigt)).rejects.toThrow(/Auszubuchen wären jetzt [-−]5,00\s€, nicht 5,00\s€\. Gebucht wurde nichts/);
  });

  /** Zugeordnet, aufgehoben und beim erneuten Zuordnen auf die alten Teile bezogen */
  async function wiederZuordnen(fall: Fall) {
    await buchen(fall, fall.gezeigt);
    const teile = await sql<{ id: string; kind: string }[]>`select id, kind from allocations where transaction_id = ${fall.transactionId} order by created_at`;
    await bank.reverseAllocation(ACTOR, teile[0]!.id);
    const { target } = fall;
    const [posten] = await sql<{ id: string }[]>`
      select id from allocations where transaction_id = ${fall.transactionId} and invoice_id = ${target.kind === "invoice" ? target.invoiceId : null} and reverses_id is null`;
    return { reassignsId: posten!.id, restReassignsId: teile.find((t) => t.kind === "kursdifferenz")?.id };
  }

  it.each<[string, () => Promise<Fall>]>([
    ["Kursdifferenz", () => inDollar(50_00, -4_80, -9_80, (target) => zahlen(target, 5_00))],
    ["Skonto nach einer Korrektur", mitErstattung],
  ])("%s neu zugeordnet: nennt den geänderten Rest, nicht den Bezug auf die aufgehobene Zuordnung", async (_, vorbereiten) => {
    const fall = await vorbereiten();
    const bezug = await wiederZuordnen(fall);
    await fall.aendern();
    await expect(buchen(fall, fall.gezeigt, bezug)).rejects.toThrow(new RegExp(`Auszubuchen wären jetzt ${euro(fall.jetzt)}, nicht ${euro(fall.gezeigt)}`));
  });

  it("ohne den angezeigten Rest nimmt die Schnittstelle der Bankseite nichts an", () => {
    const target = { kind: "invoice", invoiceId: crypto.randomUUID() };
    const angaben = { transactionId: crypto.randomUUID(), target, rest: "skonto" };
    expect(bank.restSchema.safeParse(angaben).success).toBe(false);
    expect(bank.restSchema.safeParse({ ...angaben, restBetrag: 9_00 }).success).toBe(true);
  });

  it.each<[string, () => Promise<Fall>]>([
    ["Skonto", async () => teilbezahlt("skonto", { kind: "invoice", invoiceId: await festeRechnung(100_00) }, 1)],
    ["Kursdifferenz", () => inDollar(40_00, 5_20, 55_20, (_, erste) => aufheben(erste))],
    ["Kursdifferenz auf einen Beleg", () => inDollar(-40_00, -5_20, -55_20, (_, erste) => aufheben(erste), belegInUsd)],
  ])("%s: abgewiesen, wenn die andere Zahlung gerade aufgehoben wird", async (_, vorbereiten) => {
    const fall = await vorbereiten();
    const { target } = fall;
    const halten = (halter: postgres.TransactionSql) =>
      target.kind === "invoice"
        ? halter`select id from invoices where id = ${target.invoiceId} for update`
        : halter`select id from documents where id = ${target.documentId} for update`;
    const fehler = await gleichzeitig(halten, fall.aendern, () => buchen(fall, fall.gezeigt));
    expect(fehler).toEqual([expect.stringMatching(new RegExp(`Auszubuchen wären jetzt ${euro(fall.jetzt)}`))]);
    expect(await ausgebucht(fall.transactionId)).toEqual([]);
  });
});
