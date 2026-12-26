import { ACCOUNTS } from "@haben/core";
import { parseDatevBuchungsstapel } from "@haben/import";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, draftInput, firma, umgebung, umsatz, type Zeile } from "../auswertungen/test-korrektur-ausbuchung.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Bei Bilanzierung legte das Storno vor der Leistung die Abgrenzung von Rechnung und Korrekturen zusammen. Darin stehen
 * Kostenstellen auf beiden Seiten, obwohl jede Buchung für sich in DATEV-Sätze passte (#3977).
 */

type Position = Zeile & { kost?: string };
type Dimension = "kost1" | "kost2";
type Fall = { rechnung: Position[]; korrekturen: Position[][] };

describe.skipIf(!testDatabaseUrl)("Storno vor der Leistung mit Kostenstellen (Postgres)", () => {
  const u = umgebung();

  async function kostenstelle(dimension: Dimension, code: string) {
    const [vorhanden] = await u.sql<{ id: string }[]>`select id from cost_centers where dimension = ${dimension} and code = ${code}`;
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    return vorhanden?.id ?? createCostCenter(actor, { dimension, code, name: code });
  }

  type Bezug = { correctsId?: string; replacesInvoiceId?: string; leistung?: string };

  async function beleg(dimension: Dimension, datum: string, zeilen: Position[], { correctsId, replacesInvoiceId, leistung = "2026-11-20" }: Bezug = {}) {
    const input = draftInput(u, zeilen, { datum });
    const lines = [];
    for (const [i, line] of input.lines.entries()) {
      const { kost } = zeilen[i]!;
      lines.push({ ...line, ...(kost ? { [`${dimension}Id`]: await kostenstelle(dimension, kost) } : {}) });
    }
    const draft = await u.invoices.createDraft(
      actor,
      { ...input, serviceFrom: leistung, lines, ...(replacesInvoiceId ? { replacesInvoiceId } : {}) },
      ...(correctsId ? [{ kind: "korrektur" as const, correctsId }] : []),
    );
    return u.invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
  }

  /** Rechnung vom 01.09., Korrekturen ab dem 10.09., Leistung sonst am 20.11. */
  async function rechnungMitKorrekturen(dimension: Dimension, rechnung: Position[], korrekturen: Position[][], leistung?: string) {
    const { id } = await beleg(dimension, "2026-09-01", rechnung, { leistung });
    for (const [i, zeilen] of korrekturen.entries()) await beleg(dimension, `2026-09-${10 + i}`, zeilen, { correctsId: id, leistung });
    return id;
  }

  type Buchungszeile = { konto: string; kost: string; betrag: number };

  /** Haben-Saldo je Gruppe, ohne Gruppen auf null */
  function salden(zeilen: Buchungszeile[], gruppe: (zeile: Buchungszeile) => string) {
    const summen = new Map<string, number>();
    for (const zeile of zeilen) summen.set(gruppe(zeile), (summen.get(gruppe(zeile)) ?? 0) + zeile.betrag);
    return Object.fromEntries([...summen].filter(([, summe]) => summe !== 0).sort());
  }

  const journal = (dimension: Dimension) =>
    u.sql<Buchungszeile[]>`select account as konto, coalesce(${u.sql(dimension)}, 'ohne') as kost, (credit - debit)::int as betrag from journal_lines`;

  /** Je DATEV-Satz eine Zeile für das Konto und eine für das Gegenkonto; beide tragen seine Kennung */
  async function datevStapel(dimension: Dimension): Promise<Buchungszeile[]> {
    await u.sql`update company set datev_berater_nr = '29098', datev_mandant_nr = '55003'`;
    const { datevExport } = await import("../auswertungen/datev-export.ts");
    const { bookings } = parseDatevBuchungsstapel((await datevExport(2026)).bytes);
    return bookings.flatMap(({ account, contraAccount, side, amount, costCenter1, costCenter2 }) => {
      const kost = (dimension === "kost1" ? costCenter1 : costCenter2) || "ohne";
      const betrag = side === "S" ? amount : -amount;
      return [
        { konto: account, kost, betrag: -betrag },
        { konto: contraAccount, kost, betrag },
      ];
    });
  }

  const abgrenzungen = async () =>
    (await u.sql`select 1 from journal_entries where description like 'Erlösabgrenzung Rechnung%' and date = '2026-11-20'`).length;

  /** Nach dem Storno: im Journal je Kostenstelle nichts übrig, im Stapel ebenso */
  async function allesZurueck(dimension: Dimension, kontenrahmen: "SKR03" | "SKR04", kennungen = ["ohne", "PV", "LEHRE"]) {
    const { erloese, forderungen, erhalteneAnzahlungen } = ACCOUNTS[kontenrahmen];
    const ohneSteuer: string[] = [erloese[1900], erloese[700], forderungen, erhalteneAnzahlungen];
    const jeKost = (zeilen: Buchungszeile[]) =>
      salden(
        zeilen.filter(({ konto }) => ohneSteuer.includes(konto)),
        ({ konto, kost }) => `${konto} ${kost}`,
      );
    const jeKonto = (zeilen: Buchungszeile[]) => salden(zeilen, ({ konto }) => konto);
    const gebucht = await journal(dimension);
    expect(jeKost(gebucht)).toEqual({});
    expect(jeKonto(gebucht)).toEqual({});
    const stapel = await datevStapel(dimension);
    expect(jeKonto(stapel)).toEqual({});
    expect(jeKost(stapel)).toEqual({});
    expect(new Set(stapel.map(({ kost }) => kost))).toEqual(new Set(kennungen));
  }

  const minderung = { rechnung: [{ netto: 100_000, satz: 1900, kost: "PV" }], korrekturen: [[{ netto: -30_000, satz: 1900, kost: "LEHRE" }]] } satisfies Fall;
  const umgehaengt = {
    rechnung: [
      { netto: 400_000, satz: 1900 },
      { netto: 40_000, satz: 700, kost: "PV" },
    ],
    korrekturen: [
      [
        { netto: 90_000, satz: 1900 },
        { netto: -90_000, satz: 1900, kost: "LEHRE" },
        { netto: -1_000, satz: 700, kost: "PV" },
      ],
    ],
  } satisfies Fall;
  const mehrere = {
    rechnung: [...minderung.rechnung, { netto: 50_000, satz: 700, kost: "LEHRE" }],
    korrekturen: [...minderung.korrekturen, [{ netto: -45_000, satz: 700, kost: "PV" }]],
  } satisfies Fall;

  it.each([
    { fall: "Minderung", belege: minderung, kontenrahmen: "SKR03", versteuerung: "soll", dimension: "kost1" },
    { fall: "Minderung", belege: minderung, kontenrahmen: "SKR04", versteuerung: "soll", dimension: "kost2" },
    { fall: "Minderung", belege: minderung, kontenrahmen: "SKR03", versteuerung: "ist", dimension: "kost1" },
    { fall: "Minderung", belege: minderung, kontenrahmen: "SKR04", versteuerung: "ist", dimension: "kost1" },
    { fall: "umgehängt", belege: umgehaengt, kontenrahmen: "SKR03", versteuerung: "soll", dimension: "kost1" },
    { fall: "umgehängt", belege: umgehaengt, kontenrahmen: "SKR04", versteuerung: "ist", dimension: "kost2" },
    { fall: "zwei Korrekturen, zwei Sätze", belege: mehrere, kontenrahmen: "SKR04", versteuerung: "soll", dimension: "kost1" },
    { fall: "zwei Korrekturen, zwei Sätze", belege: mehrere, kontenrahmen: "SKR03", versteuerung: "ist", dimension: "kost1" },
  ] as const)(
    "$fall, $kontenrahmen/$versteuerung, $dimension: nimmt jede Abgrenzung einzeln zurück, auch im DATEV-Stapel",
    async ({ belege, dimension, ...art }) => {
      await firma(u, { ...art, rechtsform: "gmbh" });
      const id = await rechnungMitKorrekturen(dimension, belege.rechnung, belege.korrekturen);
      const vorher = await abgrenzungen();

      await u.invoices.cancelInvoice(actor, id, "2026-10-12");

      expect(await abgrenzungen()).toBe(2 * vorher);
      await allesZurueck(dimension, art.kontenrahmen);
    },
    60_000,
  );

  it("nach einer Teilzahlung: Erlöse und Abgrenzung am Leistungstag gehen zurück, die Zahlung bleibt offen", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist", rechtsform: "gmbh" });
    const id = await rechnungMitKorrekturen("kost1", minderung.rechnung, minderung.korrekturen);
    const transactionId = await umsatz(u, 11_900, "2026-09-20");
    await u.bank.allocate(actor, { kind: "invoice", transactionId, invoiceId: id, amount: 11_900 });

    await u.invoices.cancelInvoice(actor, id, "2026-10-12");

    const { erloese, bank } = ACCOUNTS.SKR03;
    const jeKonto = salden(await journal("kost1"), ({ konto, kost }) => `${konto} ${kost}`);
    expect(Object.keys(jeKonto).filter((konto) => konto.startsWith(erloese[1900]))).toEqual([]);
    expect(jeKonto[`${bank} ohne`]).toBe(-11_900);
    const stapel = await datevStapel("kost1");
    expect(salden(stapel, ({ konto }) => konto)).toEqual(salden(await journal("kost1"), ({ konto }) => konto));
  }, 60_000);

  it.each([
    { kontenrahmen: "SKR03", versteuerung: "soll" },
    { kontenrahmen: "SKR04", versteuerung: "ist" },
  ] as const)(
    "Zahlung und Storno am Leistungstag, $kontenrahmen/$versteuerung: die Zahlung wird zur erhaltenen Anzahlung",
    async (art) => {
      await firma(u, { ...art, rechtsform: "gmbh" });
      const id = await rechnungMitKorrekturen("kost1", minderung.rechnung, minderung.korrekturen);
      const transactionId = await umsatz(u, 11_900, "2026-11-20");
      await u.bank.allocate(actor, { kind: "invoice", transactionId, invoiceId: id, amount: 11_900 });

      await u.invoices.cancelInvoice(actor, id, "2026-11-20");

      const { erloese, erhalteneAnzahlungen } = ACCOUNTS[art.kontenrahmen];
      const konten: string[] = [erloese[1900], erhalteneAnzahlungen];
      const gebucht = (await journal("kost1")).filter(({ konto }) => konten.includes(konto));
      expect(salden(gebucht, ({ konto, kost }) => `${konto} ${kost}`)).toEqual({ [`${erhalteneAnzahlungen} ohne`]: 10_000 });
    },
    60_000,
  );

  it.each(["SKR03", "SKR04"] as const)(
    "%s: auch wenn eine gemeinsame Buchung ginge, bleibt im DATEV-Stapel nichts bei einer Kostenstelle",
    async (kontenrahmen) => {
      await firma(u, { kontenrahmen, versteuerung: "soll", rechtsform: "gmbh" });
      const id = await rechnungMitKorrekturen("kost1", [{ netto: 400_000, satz: 1900 }], [[{ netto: -100_000, satz: 1900, kost: "PV" }]]);

      await u.invoices.cancelInvoice(actor, id, "2026-10-12");

      await allesZurueck("kost1", kontenrahmen, ["ohne", "PV"]);
    },
    60_000,
  );

  it.each([
    { wann: "vor der Leistung", leistung: "2026-11-20", kontenrahmen: "SKR03", versteuerung: "soll" },
    { wann: "vor der Leistung", leistung: "2026-11-20", kontenrahmen: "SKR04", versteuerung: "ist" },
    { wann: "nach der Leistung", leistung: "2026-09-01", kontenrahmen: "SKR03", versteuerung: "ist" },
    { wann: "nach der Leistung", leistung: "2026-09-01", kontenrahmen: "SKR04", versteuerung: "soll" },
  ] as const)(
    "Storno $wann, $kontenrahmen/$versteuerung: die Korrektur hatte die Kostenstelle ganz entfernt",
    async ({ leistung, ...art }) => {
      await firma(u, { ...art, rechtsform: "gmbh" });
      const korrektur: Position[] = [
        { netto: -100_000, satz: 1900, kost: "PV" },
        { netto: 90_000, satz: 1900 },
      ];
      const id = await rechnungMitKorrekturen("kost1", minderung.rechnung, [korrektur], leistung);

      await u.invoices.cancelInvoice(actor, id, "2026-10-12");

      await allesZurueck("kost1", art.kontenrahmen, ["ohne", "PV"]);
    },
    60_000,
  );

  // Mit Verrechnung kommt der Stand davor aus dem Journal (#3820), das auch abgrenzungenEinzeln liest
  it.each([
    { kontenrahmen: "SKR03", versteuerung: "soll" },
    { kontenrahmen: "SKR04", versteuerung: "ist" },
  ] as const)(
    "nach aufgehobener Verrechnung, $kontenrahmen/$versteuerung: nimmt jede Abgrenzung einzeln zurück",
    async (art) => {
      await firma(u, { ...art, rechtsform: "gmbh" });
      const { id } = await beleg("kost1", "2026-09-01", minderung.rechnung);
      const korrektur = await beleg("kost1", "2026-09-10", minderung.korrekturen[0]!, { correctsId: id });
      const verrechnung = { invoiceId: id, counterInvoiceId: korrektur.id, amount: 35_700, date: "2026-09-15", note: "Verrechnung" };
      const { ids } = await u.invoices.settleInvoices(actor, verrechnung);
      await expect(u.invoices.cancelInvoice(actor, id, "2026-10-12")).rejects.toThrow(/verrechnet/i);
      await u.invoices.reverseInvoiceSettlement(actor, ids[0]!, "2026-09-20");
      const vorher = await abgrenzungen();

      await u.invoices.cancelInvoice(actor, id, "2026-10-12");

      expect(await abgrenzungen()).toBe(2 * vorher);
      await allesZurueck("kost1", art.kontenrahmen);
    },
    60_000,
  );

  it("ohne Kostenstellen bleibt es bei einer gemeinsamen Buchung", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform: "gmbh" });
    const id = await rechnungMitKorrekturen("kost1", [{ netto: 100_000, satz: 1900 }], [[{ netto: -10_000, satz: 1900 }]]);

    await u.invoices.cancelInvoice(actor, id, "2026-10-12");

    expect(await abgrenzungen()).toBe(3);
    await allesZurueck("kost1", "SKR03", ["ohne"]);
  }, 60_000);

  it("nimmt nach einem Rechnungsaustausch nur zurück, was noch gebucht ist", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform: "gmbh" });
    const { id } = await beleg("kost1", "2026-09-01", minderung.rechnung);
    await u.invoices.cancelInvoice(actor, id, "2026-09-05");
    const ersatz = await beleg("kost1", "2026-09-06", minderung.rechnung, { replacesInvoiceId: id });
    await beleg("kost1", "2026-09-10", minderung.korrekturen[0]!, { correctsId: ersatz.id });
    const vorher = await abgrenzungen();

    await u.invoices.cancelInvoice(actor, ersatz.id, "2026-10-12");

    expect(await abgrenzungen()).toBe(vorher + 2);
    await allesZurueck("kost1", "SKR03");
  }, 60_000);

  it.each([
    {
      fall: "nach der Rechnung",
      vorher: [],
      korrektur: [
        { netto: 80_000, satz: 1900, kost: "LEHRE" },
        { netto: -90_000, satz: 1900, kost: "PV" },
      ],
    },
    {
      fall: "als letzte, danach trägt der Tag keine Kostenstelle mehr",
      vorher: minderung.korrekturen,
      korrektur: [
        { netto: -100_000, satz: 1900, kost: "PV" },
        { netto: 30_000, satz: 1900, kost: "LEHRE" },
        { netto: 50_000, satz: 1900 },
      ],
    },
  ] satisfies { fall: string; vorher: Position[][]; korrektur: Position[] }[])(
    "eine Korrektur, die für sich nicht in DATEV-Sätze passt, lehnt Haben weiter ab: $fall",
    async ({ vorher, korrektur }) => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform: "gmbh" });
      await expect(rechnungMitKorrekturen("kost1", minderung.rechnung, [...vorher, korrektur])).rejects.toThrow("Verschiedene KOST1-Kennungen");
      expect(await abgrenzungen()).toBe(1 + vorher.length);
    },
    60_000,
  );
});
