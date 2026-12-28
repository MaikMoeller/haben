import { ACCOUNTS } from "@haben/core";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, draftInput, firma, ohneAbweichung, umgebung, type Art, type Zeile } from "../auswertungen/test-korrektur-ausbuchung.ts";
import { tamper } from "../auswertungen/test-anhaengbar.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import type { DraftInput } from "./draft-schema.ts";

/*
 * Gesamtrabatt auf einem Beleg, dessen Positionen sich zu einem Steuersatz aufheben, etwa weil eine Korrektur eine Leistung
 * auf eine andere Kostenstelle umhängt. Jede Kostenstelle trägt ihren Betrag nach Rabatt; die Summen je Satz bleiben.
 */
describe.skipIf(!testDatabaseUrl)("Gesamtrabatt je Kostenstelle bei gegenläufigen Positionen (Postgres)", () => {
  const u = umgebung();
  const zehnProzent = { kind: "prozent", value: 1_000 } as const;
  type Position = Zeile & { kost1?: string; kost2?: string; rabatt?: DraftInput["discount"] };
  type Belegart = Omit<Art, "taxTreatment"> & { leistung?: string } & Pick<
      DraftInput,
      "discount" | "variant" | "deducts" | "advanceType" | "taxTreatment" | "taxDetails" | "replacesInvoiceId"
    >;

  async function kostenstelle(dimension: "kost1" | "kost2", code: string): Promise<string> {
    const [vorhanden] = await u.sql<{ id: string }[]>`select id from cost_centers where dimension = ${dimension} and code = ${code}`;
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    return vorhanden?.id ?? createCostCenter(actor, { dimension, code, name: code });
  }

  async function entwurf(
    zeilen: Position[],
    { discount = zehnProzent, leistung, datum, currency, exchangeRate, priceMode, ...felder }: Belegart,
    correctsId?: string,
  ) {
    const input = draftInput(u, zeilen, { datum, currency, exchangeRate, priceMode });
    // let: Kostenstellen nacheinander anlegen, eine kann in mehreren Positionen vorkommen.
    const lines: DraftInput["lines"] = [];
    for (const [i, { kost1, kost2, rabatt }] of zeilen.entries()) {
      lines.push({
        ...input.lines[i]!,
        ...(rabatt ? { discount: rabatt } : {}),
        ...(kost1 ? { kost1Id: await kostenstelle("kost1", kost1) } : {}),
        ...(kost2 ? { kost2Id: await kostenstelle("kost2", kost2) } : {}),
      });
    }
    return u.invoices.createDraft(
      actor,
      { ...input, ...felder, ...(leistung ? { serviceFrom: leistung } : {}), discount, lines },
      ...(correctsId ? [{ kind: "korrektur" as const, correctsId }] : []),
    );
  }

  async function beleg(zeilen: Position[], art: Belegart = {}, correctsId?: string) {
    return u.invoices.finalizeInvoice(actor, (await entwurf(zeilen, art, correctsId)).id, kleinunternehmerStand);
  }

  /** Saldo der Erlöskonten je Satz und Kostenstelle in Cent, ohne die auf null */
  async function erloese() {
    const { erloese } = ACCOUNTS[u.kr];
    const rows = await u.sql<{ konto: string; kost: string; betrag: number }[]>`
      select l.account as konto, coalesce(l.kost1, l.kost2, 'ohne') as kost, sum(l.credit - l.debit)::int as betrag
        from journal_lines l where l.account in ${u.sql([erloese[1900], erloese[700]])}
       group by 1, 2 having sum(l.credit - l.debit) <> 0 order by 1 desc, 2`;
    return Object.fromEntries(rows.map(({ konto, kost, betrag }) => [`${konto === erloese[1900] ? 19 : 7} % ${kost}`, betrag]));
  }

  async function forderungen() {
    const [row] = await u.sql<{ betrag: number }[]>`
      select coalesce(sum(debit - credit), 0)::int as betrag from journal_lines where account = ${ACCOUNTS[u.kr].forderungen}`;
    return row!.betrag;
  }

  /** Saldo je Kostenstelle auf einem Konto in Cent, ohne die auf null */
  async function saldo(konto: string) {
    const rows = await u.sql<{ kost: string; betrag: number }[]>`
      select coalesce(kost1, 'ohne') as kost, sum(credit - debit)::int as betrag from journal_lines where account = ${konto}
       group by 1 having sum(credit - debit) <> 0 order by 1`;
    return Object.fromEntries(rows.map(({ kost, betrag }) => [kost, betrag]));
  }

  /** Die Buchung aus der Zeit vor der Änderung: Beträge der zwei gegenläufigen Zeilen auf dem Erlöskonto, [heute, früher] */
  async function wieFrueherGebucht(betraege: [number, number][], konto: string = ACCOUNTS[u.kr].erloese[1900]) {
    await u.sql.begin((tx) =>
      tamper(tx, async () => {
        const geaendert = [];
        for (const [heute, frueher] of betraege) {
          geaendert.push(
            ...(await tx`update journal_lines set debit = case when debit > 0 then ${frueher}::bigint else 0 end,
              credit = case when credit > 0 then ${frueher}::bigint else 0 end
              where account = ${konto} and debit + credit = ${heute} and entry_id in (
                select entry_id from journal_lines where account = ${konto} group by entry_id having count(*) = 2) returning id`),
          );
        }
        expect(geaendert).toHaveLength(2);
      }),
    );
  }

  const rechnung: Position[] = [
    { netto: 100_000, satz: 1900 },
    { netto: 10_000, satz: 700, kost1: "PV" },
  ];
  /** 1.000,00 € von „ohne Kostenstelle“ nach LEHRE, 50,00 € weniger bei PV */
  const umhaengen: Position[] = [
    { netto: -100_000, satz: 1900 },
    { netto: 100_000, satz: 1900, kost1: "LEHRE" },
    { netto: -5_000, satz: 700, kost1: "PV" },
  ];

  /** Heben sich schon in der Rechnung auf */
  const gegenlaeufig: Position[] = [
    { netto: -100_000, satz: 1900 },
    { netto: 100_000, satz: 1900, kost1: "LEHRE" },
    { netto: 10_000, satz: 700, kost1: "PV" },
  ];

  it.each([
    { kontenrahmen: "SKR03", versteuerung: "soll" },
    { kontenrahmen: "SKR04", versteuerung: "ist" },
  ] as const)("$kontenrahmen, $versteuerung: Korrektur hängt um, Storno hebt alles auf", async (variante) => {
    await firma(u, variante);
    const original = await beleg(rechnung);
    const korrektur = await beleg(umhaengen, { datum: "2026-09-10" }, original.id);
    expect([original.gross, korrektur.gross]).toEqual([116_730, -4_815]);
    expect(await erloese()).toEqual({ "19 % LEHRE": 90_000, "7 % PV": 4_500 });
    expect(await forderungen()).toBe(111_915);
    await ohneAbweichung(u);
    await u.invoices.cancelInvoice(actor, original.id, "2026-10-12");
    expect(await erloese()).toEqual({});
    expect(await forderungen()).toBe(0);
    await ohneAbweichung(u);
  });

  it.each([
    { kontenrahmen: "SKR03", versteuerung: "ist" },
    { kontenrahmen: "SKR04", versteuerung: "soll" },
  ] as const)("$kontenrahmen, $versteuerung: Das Storno gleicht eine noch ohne Rabatt je Kostenstelle gebuchte Korrektur aus", async (variante) => {
    await firma(u, variante);
    const original = await beleg(rechnung);
    await beleg(umhaengen, { datum: "2026-09-10" }, original.id);
    await wieFrueherGebucht([[90_000, 100_000]]);
    expect(await erloese()).toEqual({ "19 % LEHRE": 100_000, "19 % ohne": -10_000, "7 % PV": 4_500 });
    await u.invoices.cancelInvoice(actor, original.id, "2026-10-12");
    expect(await erloese()).toEqual({});
  });

  it.each([
    { kontenrahmen: "SKR03", rechtsform: "einzelunternehmen", konto: "2742" },
    { kontenrahmen: "SKR04", rechtsform: "gmbh", konto: "4970" },
  ] as const)("Nicht steuerbar ($kontenrahmen, $rechtsform): Das Storno gleicht eine frühere Buchung auf Konto $konto aus", async ({ konto, ...variante }) => {
    await firma(u, { ...variante, versteuerung: "soll" });
    const art: Belegart = { taxTreatment: "nicht_steuerbar" };
    const original = await beleg([{ netto: 200_000, satz: 0 }], art);
    await beleg(
      [
        { netto: -100_000, satz: 0 },
        { netto: 99_967, satz: 0, kost1: "LEHRE" },
      ],
      { ...art, datum: "2026-09-10" },
      original.id,
    );
    expect(await saldo(konto)).toEqual({ LEHRE: 89_970, ohne: 90_000 });
    // Früher: 0,03 € Rabatt auf 0,33 €, also 9,09 % je Kostenstelle: −1.000,00 + 90,91 und 999,67 − 90,88
    const frueher: [number, number][] = [
      [90_000, 90_909],
      [89_970, 90_879],
    ];
    await wieFrueherGebucht(frueher, konto);
    await u.invoices.cancelInvoice(actor, original.id, "2026-10-12");
    expect(await saldo(konto)).toEqual({});
  });

  it.each([
    { kontenrahmen: "SKR03", rechtsform: "gmbh", konto: "8820" },
    { kontenrahmen: "SKR04", rechtsform: "einzelunternehmen", konto: "4845" },
  ] as const)("Anlagenverkauf ($kontenrahmen, $rechtsform): Das Storno gleicht eine frühere Buchung auf Konto $konto aus", async ({ konto, ...variante }) => {
    await firma(u, { ...variante, versteuerung: "soll" });
    const taxDetails = { exemption: null, ancillary: null, foreignPlace: null, assetDisposal: true };
    const original = await beleg(gegenlaeufig, { taxDetails });
    expect(await saldo(konto)).toEqual({ LEHRE: 90_000, ohne: -90_000 });
    await wieFrueherGebucht([[90_000, 100_000]], konto);
    await u.invoices.cancelInvoice(actor, original.id, "2026-10-12");
    expect(await saldo(konto)).toEqual({});
  });

  it("KOST2: Korrektur und Storno wie bei KOST1", async () => {
    const original = await beleg([
      { netto: 100_000, satz: 1900, kost2: "NORD" },
      { netto: 10_000, satz: 700 },
    ]);
    await beleg(
      [
        { netto: -100_000, satz: 1900, kost2: "NORD" },
        { netto: 100_000, satz: 1900 },
        { netto: -5_000, satz: 700 },
      ],
      { datum: "2026-09-10" },
      original.id,
    );
    expect(await erloese()).toEqual({ "19 % ohne": 90_000, "7 % ohne": 4_500 });
    await u.invoices.cancelInvoice(actor, original.id, "2026-10-12");
    expect(await erloese()).toEqual({});
  });

  it("Fester Gesamtrabatt: derselbe Anteil auf jeder Position", async () => {
    const original = await beleg(rechnung, { discount: { kind: "betrag", value: 11_000 } });
    const korrektur = await beleg(umhaengen, { datum: "2026-09-10", discount: { kind: "betrag", value: -500 } }, original.id);
    expect([original.net, korrektur.net]).toEqual([99_000, -4_500]);
    expect(await erloese()).toEqual({ "19 % LEHRE": 90_000, "7 % PV": 4_500 });
    await u.invoices.cancelInvoice(actor, original.id, "2026-10-12");
    expect(await erloese()).toEqual({});
  });

  it("Fester Gesamtrabatt nach einem Positionsrabatt: Der Anteil gilt auf die schon rabattierten Positionen", async () => {
    const original = await beleg(rechnung);
    // −1.000,00 + (1.250,00 − 20 %) − 50,00 = −50,00; 5,00 € davon sind 10 %
    await beleg(
      [
        { netto: -100_000, satz: 1900 },
        { netto: 125_000, satz: 1900, kost1: "LEHRE", rabatt: { kind: "prozent", value: 2_000 } },
        { netto: -5_000, satz: 700, kost1: "PV" },
      ],
      { datum: "2026-09-10", discount: { kind: "betrag", value: -500 } },
      original.id,
    );
    expect(await erloese()).toEqual({ "19 % LEHRE": 90_000, "7 % PV": 4_500 });
  });

  it("Bruttopreise: Der Rabatt wirkt auf das Netto der Positionen", async () => {
    const art: Belegart = { priceMode: "brutto" };
    const original = await beleg(
      [
        { netto: 119_000, satz: 1900 },
        { netto: 10_700, satz: 700, kost1: "PV" },
      ],
      art,
    );
    await beleg(
      [
        { netto: -119_000, satz: 1900 },
        { netto: 119_000, satz: 1900, kost1: "LEHRE" },
        { netto: -5_350, satz: 700, kost1: "PV" },
      ],
      { ...art, datum: "2026-09-10" },
      original.id,
    );
    expect(await erloese()).toEqual({ "19 % LEHRE": 90_000, "7 % PV": 4_500 });
    await u.invoices.cancelInvoice(actor, original.id, "2026-10-12");
    expect(await erloese()).toEqual({});
  });

  it("Fremdwährung: Rabatt in der Belegwährung, Erlöse in Euro; Storno auch zu einer früheren Buchung", async () => {
    const art: Belegart = { currency: "CHF", exchangeRate: "0.9" };
    const original = await beleg(rechnung, art);
    await beleg(umhaengen, { ...art, datum: "2026-09-10" }, original.id);
    expect(await erloese()).toEqual({ "19 % LEHRE": 100_000, "7 % PV": 5_000 });
    await wieFrueherGebucht([[100_000, 111_111]]);
    await u.invoices.cancelInvoice(actor, original.id, "2026-10-12");
    expect(await erloese()).toEqual({});
  });

  it("Schlussrechnung mit Abschlag: Rest je Kostenstelle nach Rabatt, Storno gleicht auch eine frühere Buchung aus", async () => {
    const abschlag = await beleg([{ netto: 50_000, satz: 700 }], { discount: null, variant: "abschlag", advanceType: "teilleistung" });
    const schluss = await beleg(
      [
        { netto: -100_000, satz: 1900 },
        { netto: 100_000, satz: 1900, kost1: "LEHRE" },
        { netto: 200_000, satz: 700, kost1: "PV" },
      ],
      { datum: "2026-09-20", variant: "schluss", deducts: [abschlag.id] },
    );
    expect(schluss.net).toBe(130_000);
    expect(await erloese()).toEqual({ "19 % LEHRE": 90_000, "19 % ohne": -90_000, "7 % PV": 130_000, "7 % ohne": 50_000 });
    await wieFrueherGebucht([[90_000, 100_000]]);
    await u.invoices.cancelInvoice(actor, schluss.id, "2026-10-12");
    expect(await erloese()).toEqual({ "7 % ohne": 50_000 });
  });

  it("Schlussrechnung in Fremdwährung: Rabatt in der Belegwährung, Storno auch zu einer früheren Buchung", async () => {
    const art: Belegart = { currency: "CHF", exchangeRate: "0.9" };
    const abschlag = await beleg([{ netto: 45_000, satz: 700 }], { ...art, discount: null, variant: "abschlag", advanceType: "teilleistung" });
    const schluss = await beleg(
      [
        { netto: -100_000, satz: 1900 },
        { netto: 100_000, satz: 1900, kost1: "LEHRE" },
        { netto: 200_000, satz: 700, kost1: "PV" },
      ],
      { ...art, datum: "2026-09-20", variant: "schluss", deducts: [abschlag.id] },
    );
    // 7 %: 2.000,00 − 10 % − 450,00 = 1.350,00 CHF = 1.500,00 €
    expect(await erloese()).toEqual({ "19 % LEHRE": 100_000, "19 % ohne": -100_000, "7 % PV": 150_000, "7 % ohne": 50_000 });
    await wieFrueherGebucht([[100_000, 111_111]]);
    await u.invoices.cancelInvoice(actor, schluss.id, "2026-10-12");
    expect(await erloese()).toEqual({ "7 % ohne": 50_000 });
  });

  it.each(["einzelunternehmen", "gmbh"] as const)("Rechnungsaustausch (%s): Ersatz und dessen Storno folgen der früheren Buchung", async (rechtsform) => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform });
    const original = await beleg(gegenlaeufig);
    await wieFrueherGebucht([[90_000, 100_000]]);
    const frueher = { "19 % LEHRE": 100_000, "19 % ohne": -100_000, "7 % PV": 9_000 };
    await u.invoices.cancelInvoice(actor, original.id, "2026-10-12");
    expect(await erloese()).toEqual({});
    const ersatz = await u.invoices.copyInvoice(actor, original.id, "2026-10-13", { replacement: true });
    await u.invoices.finalizeInvoice(actor, ersatz.id, kleinunternehmerStand);
    expect(await erloese()).toEqual(frueher);
    await u.invoices.cancelInvoice(actor, ersatz.id, "2026-10-14");
    expect(await erloese()).toEqual({});
  });

  it("Schlussrechnung in Fremdwährung: gegenläufige Kostenstellen im Satz des Abzugs, aufgeteilt in der Belegwährung", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const art: Belegart = { currency: "CHF", exchangeRate: "0.8" };
    const a = await beleg([{ netto: 45_000, satz: 1900 }], { ...art, discount: null, variant: "abschlag", advanceType: "teilleistung" });
    const vorher = await erloese();
    const schluss = await beleg(
      [
        { netto: -100_000, satz: 1900 },
        { netto: 300_000, satz: 1900, kost1: "LEHRE" },
      ],
      { ...art, datum: "2026-10-05", variant: "schluss", deducts: [a.id] },
    );
    // Nach Rabatt −900 und 2.700 CHF, vom Abzug über 450 CHF −225 und 675: Rest −675 und 2.025 CHF zu 0,8
    expect(await erloese()).toEqual({ "19 % LEHRE": 253_125, "19 % ohne": vorher["19 % ohne"]! - 84_375 });
    await u.invoices.cancelInvoice(actor, schluss.id, "2026-10-12");
    expect(await erloese()).toEqual(vorher);
  });

  it("Rechnungsaustausch: Ein Ersatz mit Positionsrabatt statt Gesamtrabatt trüge andere Beträge als eine frühere Buchung", async () => {
    const original = await beleg(gegenlaeufig);
    await wieFrueherGebucht([[90_000, 100_000]]);
    await u.invoices.cancelInvoice(actor, original.id, "2026-10-12");
    const { id } = await entwurf(
      gegenlaeufig.map((position) => ({ ...position, rabatt: zehnProzent })),
      { discount: null, datum: "2026-10-13", leistung: "2026-09-01", replacesInvoiceId: original.id },
    );
    await expect(u.invoices.finalizeInvoice(actor, id, kleinunternehmerStand)).rejects.toThrow(
      "Die Erlöse je Kostenstelle und Erlöskonto müssen beim Rechnungsaustausch unverändert bleiben.",
    );
  });

  it("Rechnungsaustausch: Ein Ersatz ohne Gesamtrabatt trüge andere Beträge als die heutige Buchung", async () => {
    const original = await beleg(gegenlaeufig);
    expect(await erloese()).toEqual({ "19 % LEHRE": 90_000, "19 % ohne": -90_000, "7 % PV": 9_000 });
    await u.invoices.cancelInvoice(actor, original.id, "2026-10-12");
    const { id } = await entwurf(gegenlaeufig.with(2, { netto: 9_000, satz: 700, kost1: "PV" }), {
      discount: null,
      datum: "2026-10-13",
      leistung: "2026-09-01",
      replacesInvoiceId: original.id,
    });
    await expect(u.invoices.finalizeInvoice(actor, id, kleinunternehmerStand)).rejects.toThrow(
      "Die Erlöse je Kostenstelle und Erlöskonto müssen beim Rechnungsaustausch unverändert bleiben.",
    );
  });

  it("Schlussrechnung einer GmbH nach Anzahlung: Abzug und Rest ergeben je Kostenstelle den Erlös nach Rabatt", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform: "gmbh" });
    const anzahlung = await beleg([{ netto: 100, satz: 1900 }], { discount: null, variant: "abschlag", advanceType: "anzahlung" });
    await beleg(
      [
        { netto: -100_000, satz: 1900 },
        { netto: 100_333, satz: 1900, kost1: "LEHRE" },
      ],
      { datum: "2026-09-20", variant: "schluss", deducts: [anzahlung.id] },
    );
    expect(await erloese()).toEqual({ "19 % LEHRE": 90_300, "19 % ohne": -90_000 });
  });

  describe("GmbH mit Leistungsdatum", () => {
    it.each([
      { kontenrahmen: "SKR03", versteuerung: "soll" },
      { kontenrahmen: "SKR04", versteuerung: "ist" },
    ] as const)("$kontenrahmen, $versteuerung: Korrektur und Storno nach der Leistung", async (variante) => {
      await firma(u, { ...variante, rechtsform: "gmbh" });
      const original = await beleg(rechnung);
      expect(original.advanceAccounting).toBe("deferred");
      await beleg(umhaengen, { datum: "2026-09-10" }, original.id);
      expect(await erloese()).toEqual({ "19 % LEHRE": 90_000, "7 % PV": 4_500 });
      await u.invoices.cancelInvoice(actor, original.id, "2026-10-12");
      expect(await erloese()).toEqual({});
    });

    it("Fester Gesamtrabatt: Das Storno gleicht eine früher gebuchte Korrektur aus", async () => {
      await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll", rechtsform: "gmbh" });
      const original = await beleg(rechnung, { discount: { kind: "betrag", value: 11_000 } });
      await beleg(umhaengen, { datum: "2026-09-10", discount: { kind: "betrag", value: -500 } }, original.id);
      await wieFrueherGebucht([[90_000, 100_000]]);
      await u.invoices.cancelInvoice(actor, original.id, "2026-10-12");
      expect(await erloese()).toEqual({});
    });

    it("Das Storno gleicht eine früher gebuchte Korrektur aus, auch neben einer gleichen neuen", async () => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform: "gmbh" });
      const original = await beleg(rechnung);
      const hin = umhaengen.with(2, { netto: -2_000, satz: 700, kost1: "PV" });
      const zurueck: Position[] = [
        { netto: 100_000, satz: 1900 },
        { netto: -100_000, satz: 1900, kost1: "LEHRE" },
        { netto: -1_000, satz: 700, kost1: "PV" },
      ];
      await beleg(hin, { datum: "2026-09-10" }, original.id);
      await wieFrueherGebucht([[90_000, 100_000]]);
      await beleg(zurueck, { datum: "2026-09-11" }, original.id);
      expect(await erloese()).toEqual({ "19 % LEHRE": 10_000, "19 % ohne": 80_000, "7 % PV": 6_300 });
      await beleg(hin, { datum: "2026-09-12" }, original.id);
      expect(await erloese()).toEqual({ "19 % LEHRE": 100_000, "19 % ohne": -10_000, "7 % PV": 4_500 });
      await u.invoices.cancelInvoice(actor, original.id, "2026-10-12");
      expect(await erloese()).toEqual({});
    });

    it.each([
      { erste: "mit", betrag: 100_000, pv: 5_000, discount: zehnProzent },
      { erste: "ohne", betrag: 90_000, pv: 4_500, discount: null },
    ])("Zwei Korrekturen, die erste $erste Gesamtrabatt: Die zweite gilt nicht als früher gebucht, nur weil ihr die erste gleicht", async (k) => {
      await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll", rechtsform: "gmbh" });
      const original = await beleg([
        { netto: 200_000, satz: 1900 },
        { netto: 20_000, satz: 700, kost1: "PV" },
      ]);
      const korrektur = (betrag: number, pv: number): Position[] => [
        { netto: -betrag, satz: 1900 },
        { netto: betrag, satz: 1900, kost1: "LEHRE" },
        { netto: -pv, satz: 700, kost1: "PV" },
      ];
      await beleg(korrektur(k.betrag, k.pv), { datum: "2026-09-10", discount: k.discount }, original.id);
      await beleg(korrektur(90_000, 5_000), { datum: "2026-09-11" }, original.id);
      expect(await erloese()).toEqual({ "19 % LEHRE": 171_000, "19 % ohne": 9_000, "7 % PV": 9_000 });
      await u.invoices.cancelInvoice(actor, original.id, "2026-10-12");
      expect(await erloese()).toEqual({});
    });

    it("Storno vor der Leistung nimmt die vordatierten Erlöse so zurück, wie sie gebucht sind", async () => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform: "gmbh" });
      const original = await beleg(rechnung, { leistung: "2026-11-20" });
      await beleg(umhaengen, { datum: "2026-09-10", leistung: "2026-11-20" }, original.id);
      expect(await erloese()).toEqual({ "19 % LEHRE": 90_000, "7 % PV": 4_500 });
      await wieFrueherGebucht([[90_000, 100_000]]);
      await u.invoices.cancelInvoice(actor, original.id, "2026-10-12");
      expect(await erloese()).toEqual({});
    });
  });
});
