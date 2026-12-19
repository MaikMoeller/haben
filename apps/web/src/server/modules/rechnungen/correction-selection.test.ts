import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, draftInput, firma, korrektur, rechnung, umgebung, umsatz, type Zeile } from "../auswertungen/test-korrektur-ausbuchung.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import type { DraftInput } from "./index.ts";

describe.skipIf(!testDatabaseUrl)("Positionen oder Restbetrag für eine Korrektur (#3229, Postgres)", () => {
  const u = umgebung();
  const tag = "2026-11-12";
  const rest = (id: string) => u.invoices.createCorrection(actor, id, tag, { kind: "rest" });
  const auswahl = (id: string, lineIds: string[]) => u.invoices.createCorrection(actor, id, tag, { kind: "positionen", lineIds });
  const fest = (id: string) => u.invoices.finalizeInvoice(actor, id, kleinunternehmerStand);
  const neu = async (input: DraftInput) => fest((await u.invoices.createDraft(actor, input)).id);
  const zeilen = async (id: string) => (await u.invoices.getInvoice(id))!.lines;
  const betrag = (netto: number, satz: Zeile["satz"] = 1900): Zeile => ({ netto, satz });

  async function schluss(leistung: Zeile[], anzahlung: Zeile[], optionen: Partial<DraftInput> = {}) {
    const art = { priceMode: optionen.priceMode };
    const a = await neu({ ...draftInput(u, anzahlung, art), variant: "abschlag" });
    return neu({ ...draftInput(u, leistung, { ...art, datum: "2026-09-15" }), ...optionen, variant: "schluss", deducts: [a.id] });
  }

  it("übernimmt zwei aus zwanzig in Rechnungsreihenfolge und lässt Menge und Preis bearbeiten", async () => {
    const r = await rechnung(
      u,
      Array.from({ length: 20 }, (_, i) => betrag(1000 * (i + 1))),
    );
    const pos = await zeilen(r.id);
    const k = await auswahl(r.id, [pos[18]!.id, pos[2]!.id]);
    expect((await zeilen(k.id)).map((l) => l.unitPrice)).toEqual([-3000, -19000]);
    const input = draftInput(u, [betrag(-500), betrag(-19000)], { datum: tag });
    input.lines[0]!.quantity = 2000;
    expect(await u.invoices.updateDraft(actor, k.id, input)).toMatchObject({ net: -20000 });
    expect(await fest(k.id)).toMatchObject({ net: -20000 });
  }, 40000);

  it("prüft die Positionsauswahl nach einem gleichzeitigen Storno erneut", async () => {
    const r = await rechnung(u, [betrag(10000), betrag(20000)]);
    const [leistung] = await zeilen(r.id);
    // Die Rechnung so lange sperren, bis zuerst das Storno und dann die Auswahl auf sie warten.
    const wartende = async () => {
      const [row] = await u.sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
      return row!.n;
    };
    const { storno, entwurf } = await u.sql.begin(async (tx) => {
      await tx`select id from invoices where id = ${r.id} for update`;
      const storno = u.invoices.cancelInvoice(actor, r.id, tag);
      await expect.poll(wartende, { timeout: 5000 }).toBe(1);
      const entwurf = auswahl(r.id, [leistung!.id]).then(
        () => "angelegt",
        (e: Error) => e.message,
      );
      await expect.poll(wartende, { timeout: 5000 }).toBe(2);
      return { storno, entwurf };
    });
    expect((await storno).status).toBe("final");
    expect(await entwurf).toMatch(/bereits storniert/);
    expect((await u.invoices.getInvoice(r.id))!.correctedBy).toMatchObject([{ kind: "storno", status: "final" }]);
  }, 40000);

  it("weist leere, doppelte, fremde und Abzugspositionen ab, ohne einen Entwurf anzulegen", async () => {
    const s = await schluss([betrag(20000)], [betrag(10000)]);
    const [leistung, abzug] = await zeilen(s.id);
    const [fremd] = await zeilen(abzug!.deductionOf!);
    for (const ids of [[], [leistung!.id, leistung!.id], [fremd!.id], [abzug!.id], [leistung!.id, fremd!.id]]) {
      await expect(auswahl(s.id, ids)).rejects.toThrow(/Position/);
    }
    expect((await u.invoices.getInvoice(s.id))!.correctedBy).toEqual([]);
  }, 40000);

  it("berücksichtigt den festen Gesamtrabatt anteilig nach dem Positionsrabatt", async () => {
    const input = draftInput(u, [betrag(12000), betrag(20000)], {});
    const r = await neu({
      ...input,
      lines: [{ ...input.lines[0]!, discount: { kind: "betrag", value: 2000 } }, input.lines[1]!],
      discount: { kind: "betrag", value: 3000 },
    });
    const [a] = await zeilen(r.id);
    const k = await auswahl(r.id, [a!.id]);
    expect(k).toMatchObject({ net: -9000, discountAmount: -1000 });
    expect(await zeilen(k.id)).toMatchObject([{ unitPrice: -12000, discountAmount: -2000 }]);
    expect(await fest(k.id)).toMatchObject({ gross: -10710 });
  }, 40000);

  it("teilt einen Cent Gesamtrabatt bei getrennten Auswahlen nicht doppelt zu", async () => {
    const r = await neu({ ...draftInput(u, [betrag(100), betrag(100)], {}), discount: { kind: "betrag", value: 1 } });
    const [a, b] = await zeilen(r.id);
    const erste = await auswahl(r.id, [a!.id]);
    const zweite = await auswahl(r.id, [b!.id]);
    expect(erste.net + zweite.net).toBe(-r.net);
  }, 40000);

  it("lässt den Rundungscent einer Auswahl beim ursprünglichen Steuersatz", async () => {
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "ist", rechtsform: "gmbh" });
    // 1 Cent Rabatt entfällt auf die erste der zwei Positionen zu 19 %. Die dritte bleibt mit 10,03 € + 1,91 € stehen.
    const r = await neu({ ...draftInput(u, [betrag(1003), betrag(1003, 700), betrag(1003)], {}), discount: { kind: "betrag", value: 1 } });
    const [a, b] = await zeilen(r.id);
    const k = await auswahl(r.id, [a!.id, b!.id]);
    expect(k.gross).toBe(-2265);
    expect(r.gross + (await fest(k.id)).gross).toBe(1194);
    expect((await u.invoices.invoiceDocumentTotals(k.id)).taxes).toMatchObject([
      { rate: 1900, base: -1002, tax: -190 },
      { rate: 700, base: -1003, tax: -70 },
    ]);
  }, 40000);

  it("1.000 € brutto abzüglich 300 € und 100 € ergibt −600 € trotz Zahlung und offenem Entwurf", async () => {
    const s = await schluss([betrag(100000)], [betrag(30000)], { priceMode: "brutto" });
    await u.bank.allocate(actor, { kind: "invoice", transactionId: await umsatz(u, 70000), invoiceId: s.id, amount: 70000 });
    await korrektur(u, s.id, [betrag(-10000)], { priceMode: "brutto", datum: "2026-10-10" });
    expect((await u.invoices.correctionDetails(s)).correctionRemainder).toEqual({ gross: 60000, problem: null });
    const erster = await rest(s.id);
    expect(erster).toMatchObject({ status: "draft", gross: -60000, priceMode: "brutto" });
    expect(await zeilen(erster.id)).toMatchObject([{ unitPrice: -60000, deductionOf: null }]);
    const zweiter = await rest(s.id);
    expect(await fest(erster.id)).toMatchObject({ gross: -60000 });
    await expect(fest(zweiter.id)).rejects.toThrow(/unter 0|Rechnungsrest/);
    expect((await u.invoices.correctionDetails(s)).correctionRemainder?.problem).toMatch(/kein Restbetrag/);
    await expect(rest(s.id)).rejects.toThrow(/kein Restbetrag/);
    expect(await u.invoices.openAbschlaege()).toEqual([]);
  }, 40000);

  it("mindert nach Abzug, 10 % Gesamtrabatt und Teilkorrektur den centgenauen Rest je Satz", async () => {
    const s = await schluss([betrag(20000), betrag(10000, 700)], [betrag(5000), betrag(2000, 700)], { discount: { kind: "prozent", value: 1000 } });
    const teil = await korrektur(u, s.id, [betrag(-50)], { datum: "2026-10-10" });
    const k = await rest(s.id);
    expect(k).toMatchObject({ net: -19950, tax: -2951, gross: -22901, discountPercent: null, discountAmount: null });
    expect((await zeilen(k.id)).map((l) => [l.taxRate, l.unitPrice])).toEqual([
      [1900, -12950],
      [700, -7000],
    ]);
    const final = await fest(k.id);
    expect(final.tax + teil.tax + s.tax).toBe(0);
    expect(final.gross + teil.gross + s.gross).toBe(0);
  }, 40000);

  it("verdichtet einen Rest mit gebuchten Kostenstellen nicht zu einer unzugeordneten Position", async () => {
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const k1 = await createCostCenter(actor, { dimension: "kost1", code: "REST1", name: "Projekt" });
    const k2 = await createCostCenter(actor, { dimension: "kost2", code: "REST2", name: "Bereich" });
    const input = draftInput(u, [betrag(12000), betrag(8000)], { datum: "2026-09-15" });
    const a = await neu({ ...draftInput(u, [betrag(5000)], {}), variant: "abschlag" });
    const s = await neu({
      ...input,
      variant: "schluss",
      deducts: [a.id],
      lines: [
        { ...input.lines[0]!, kost1Id: k1 },
        { ...input.lines[1]!, kost2Id: k2 },
      ],
    });
    expect((await u.invoices.correctionDetails(s)).correctionRemainder).toMatchObject({ problem: expect.stringContaining("Kostenstellen") });
    await expect(rest(s.id)).rejects.toThrow(/Kostenstellen/);
    const [leistung] = await zeilen(s.id);
    const k = await auswahl(s.id, [leistung!.id]);
    expect(await zeilen(k.id)).toMatchObject([{ kost1Id: k1 }]);
  }, 40000);

  it("berücksichtigt Kostenstellen aus festgeschriebenen Korrekturen, aber keine Entwürfe", async () => {
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const kostenstelle = await createCostCenter(actor, { dimension: "kost1", code: "REST3", name: "Projekt" });
    const s = await schluss([betrag(20000)], [betrag(5000)]);
    const input = draftInput(u, [betrag(-1000)], { datum: "2026-10-10" });
    const teil = await u.invoices.createDraft(
      actor,
      { ...input, lines: [{ ...input.lines[0]!, kost1Id: kostenstelle }] },
      { kind: "korrektur", correctsId: s.id },
    );
    expect((await u.invoices.correctionDetails(s)).correctionRemainder?.problem).toBeNull();
    await fest(teil.id);
    await expect(rest(s.id)).rejects.toThrow(/Kostenstellen/);
  }, 40000);

  it("verweigert den Rest bei Ausbuchung und auf normalen Rechnungen, das Storno bleibt getrennt", async () => {
    const r = await rechnung(u, [betrag(10000)]);
    await expect(rest(r.id)).rejects.toThrow(/Schlussrechnung/);
    const s = await schluss([betrag(20000)], [betrag(5000)]);
    await u.bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: s.id, date: "2026-11-10", amount: 1000 });
    expect((await u.invoices.correctionDetails(s)).correctionRemainder?.problem).toMatch(/10,00\s€.*ausgebucht.*Ausbuchung auf/);
    await expect(rest(s.id)).rejects.toThrow(/ausgebucht/);
    expect((await u.invoices.getInvoice(s.id))!.correctedBy).toEqual([]);
  }, 40000);
});
