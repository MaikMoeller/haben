import { ACCOUNTS, finalAbschlaege } from "@haben/core";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import {
  actor,
  type Art,
  draftInput,
  firma,
  korrektur,
  korrekturEntwurf,
  ohneAbweichung,
  saldo,
  umgebung,
  umsatz,
  type Zeile,
} from "../auswertungen/test-korrektur-ausbuchung.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { computeVatFigures } from "../umsatzsteuer/index.ts";
import type { DraftInput } from "./index.ts";

/*
 * Schlussrechnung nach berichtigter Abschlagsrechnung (#3861): In der Endrechnung sind die vereinnahmten Teilentgelte und
 * die auf sie entfallenden Steuerbeträge abzusetzen, wenn darüber Rechnungen ausgestellt sind (§ 14 Abs. 5 Satz 2 UStG,
 * https://www.gesetze-im-internet.de/ustg_1980/__14.html). Abgezogen wird deshalb, was nach den Korrekturen übrig ist.
 *
 * Beispiel aus dem Issue: Anzahlung 1.000,00 € zu 19 % und 100,00 € zu 7 %, davon 50,00 € zu 7 % zurückgenommen und
 * verrechnet, der Kunde zahlt 1.243,50 €. Leistung 3.000,00 € zu 19 %.
 */
describe.skipIf(!testDatabaseUrl)("Schlussrechnung nach berichtigter Abschlagsrechnung (#3861, Postgres)", () => {
  const u = umgebung();
  const zu19 = (netto: number): Zeile => ({ netto, satz: 1900 });
  const zu7 = (netto: number): Zeile => ({ netto, satz: 700 });
  const fest = (id: string) => u.invoices.finalizeInvoice(actor, id, kleinunternehmerStand);
  const zahle = async (invoiceId: string, amount: number, datum: string) =>
    u.bank.allocate(actor, { kind: "invoice", transactionId: await umsatz(u, amount, datum), invoiceId, amount });
  const ustSaldo = (satz: 1900 | 700) => saldo(u, [ACCOUNTS[u.kr].ust[satz], ACCOUNTS[u.kr].ustNichtFaellig[satz]]);
  const veraltet = async (id: string) => {
    const { invoice, lines } = (await u.invoices.getInvoice(id))!;
    return u.invoices.abzugVeraltet(invoice, lines);
  };
  const abzuege = async (id: string) => (await u.invoices.getInvoice(id))!.lines.filter((l) => l.deductionOf).map((l) => [l.taxRate, l.unitPrice]);

  async function abschlag(zeilen: Zeile[], art: Art = {}) {
    const input = { ...draftInput(u, zeilen, { datum: "2026-09-01", ...art }), serviceFrom: null, variant: "abschlag" as const };
    return fest((await u.invoices.createDraft(actor, input)).id);
  }

  /** Korrektur im September, mit der Abschlagsrechnung verrechnet; der Kunde zahlt den Rest */
  async function berichtigtUndBezahlt(zeilen: Zeile[], minderung: Zeile[], art: Art = {}) {
    const a = await abschlag(zeilen, art);
    const k = await korrektur(u, a.id, minderung, { ...art, datum: "2026-09-10" });
    await u.invoices.settleInvoices(actor, { invoiceId: a.id, counterInvoiceId: k.id, amount: -k.gross, date: "2026-09-12", note: "Teil zurückgenommen" });
    await zahle(a.id, a.gross + k.gross, "2026-09-20");
    return a;
  }

  const schlussInput = (deducts: string[], zeilen = [zu19(300_000)], { leistung = "2026-10-05", ...art }: Art & { leistung?: string } = {}): DraftInput => ({
    ...draftInput(u, zeilen, { datum: "2026-10-05", ...art }),
    serviceFrom: leistung,
    variant: "schluss",
    deducts,
  });
  const schlussEntwurf = (deducts: string[], zeilen?: Zeile[], art?: Art) => u.invoices.createDraft(actor, schlussInput(deducts, zeilen, art));

  it.each([
    { kontenrahmen: "SKR03", versteuerung: "ist", rechtsform: "einzelunternehmen" },
    { kontenrahmen: "SKR04", versteuerung: "ist", rechtsform: "gmbh" },
    { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform: "gmbh" },
    { kontenrahmen: "SKR04", versteuerung: "soll", rechtsform: "einzelunternehmen" },
  ] as const)(
    "$kontenrahmen, $versteuerung, $rechtsform: zieht 1.243,50 € ab, die Umsatzsteuer zu 7 % hebt sich auf",
    async (stand) => {
      await firma(u, stand);
      const a = await berichtigtUndBezahlt([zu19(100_000), zu7(10_000)], [zu7(-5_000)]);
      expect(await computeVatFigures({ year: 2026, month: 9 })).toMatchObject({ kz81: 100_000, tax81: 19_000, kz86: 5_000, tax86: 350 });
      const s = await fest((await schlussEntwurf([a.id])).id);
      expect(await abzuege(s.id)).toEqual([
        [1900, -100_000],
        [700, -5_000],
      ]);
      expect(s).toMatchObject({ net: 195_000, tax: 37_650, gross: 232_650 });

      await zahle(s.id, 232_650, "2026-11-03");
      // Ist: Monat der Zahlung; Soll: Monat der Schlussrechnung
      const month = stand.versteuerung === "ist" ? 11 : 10;
      expect(await computeVatFigures({ year: 2026, month })).toMatchObject({ kz81: 200_000, tax81: 38_000, kz86: -5_000, tax86: -350 });
      expect(await ustSaldo(700)).toBe(0);
      expect(await ustSaldo(1900)).toBe(57_000);
      await ohneAbweichung(u);
    },
    60_000,
  );

  it("lässt einen ganz zurückgenommenen Steuersatz aus dem Abzug weg", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const a = await berichtigtUndBezahlt([zu19(100_000), zu7(10_000)], [zu7(-10_000)]);
    const s = await fest((await schlussEntwurf([a.id])).id);
    expect(await abzuege(s.id)).toEqual([[1900, -100_000]]);
    await zahle(s.id, 238_000, "2026-11-03");
    expect(await ustSaldo(700)).toBe(0);
    expect(await ustSaldo(1900)).toBe(57_000);
    await ohneAbweichung(u);
  }, 60_000);

  it("zieht bei Bruttopreisen den Bruttorest je Satz ab", async () => {
    const art = { priceMode: "brutto" } as const;
    const a = await berichtigtUndBezahlt([zu19(119_000), zu7(10_700)], [zu7(-5_350)], art);
    const s = await schlussEntwurf([a.id], [zu19(357_000)], art);
    expect(await abzuege(s.id)).toEqual([
      [1900, -119_000],
      [700, -5_350],
    ]);
    expect(s.gross).toBe(232_650);
  }, 60_000);

  it("zählt nur festgeschriebene Korrekturen", async () => {
    const a = await abschlag([zu19(100_000), zu7(10_000)]);
    await korrekturEntwurf(u, a.id, [zu7(-5_000)], { datum: "2026-09-10" });
    expect((await schlussEntwurf([a.id])).gross).toBe(357_000 - 129_700);
  }, 60_000);

  it("schreibt einen Entwurf erst fest, wenn er nach der Korrektur neu gespeichert ist", async () => {
    const a = await abschlag([zu19(100_000), zu7(10_000)]);
    expect(await u.invoices.abschlagLinks(a.id)).toMatchObject({ abziehbar: true });
    const s = await schlussEntwurf([a.id]);
    expect(await veraltet(s.id)).toBe(false);
    await korrektur(u, a.id, [zu7(-5_000)], { datum: "2026-09-10" });
    expect(await veraltet(s.id)).toBe(true);
    expect(await u.invoices.finalizeIssues(s.id)).toEqual([expect.stringMatching(/Abschlagsrechnung 2026-001 .*berichtigt. Speichere den Entwurf neu/)]);
    await expect(fest(s.id)).rejects.toThrow(/berichtigt/);
    await u.invoices.updateDraft(actor, s.id, schlussInput([a.id]));
    expect(await veraltet(s.id)).toBe(false);
    expect(await u.invoices.finalizeIssues(s.id)).toEqual([]);
    expect((await fest(s.id)).gross).toBe(232_650);
  }, 60_000);

  it("schreibt nach einer Korrektur in einem anderen Tab keinen Betrag fest, den das offene Formular nicht zeigt", async () => {
    const a = await abschlag([zu19(100_000), zu7(10_000)]);
    const geoeffnet = await schlussEntwurf([a.id]);
    await korrekturEntwurf(u, a.id, [zu7(-1_000)], { datum: "2026-09-10" });
    expect((await u.invoices.invoiceWithVersion(geoeffnet.id))!.version).toBe(geoeffnet.version);
    await korrektur(u, a.id, [zu7(-5_000)], { datum: "2026-09-10" });

    // „Festschreiben“ speichert ungespeicherte Änderungen zuerst; beide Aufrufe nennen den Stand, den das Formular zeigt
    const { id, version } = geoeffnet;
    await expect(u.invoices.updateDraft(actor, id, schlussInput([a.id]), version)).rejects.toThrow(/zwischenzeitlich geändert. Lade die Seite neu/);
    await expect(u.invoices.finalizeInvoice(actor, id, kleinunternehmerStand, undefined, version)).rejects.toThrow(/zwischenzeitlich geändert/);
    expect(await abzuege(id)).toEqual([
      [1900, -100_000],
      [700, -10_000],
    ]);

    const neu = (await u.invoices.invoiceWithVersion(id))!.version!;
    const gespeichert = await u.invoices.updateDraft(actor, id, schlussInput([a.id]), neu);
    expect((await u.invoices.finalizeInvoice(actor, id, kleinunternehmerStand, undefined, gespeichert.version)).gross).toBe(232_650);
  }, 60_000);

  it("prüft vor dem Festschreiben auch Abschläge, die erst im Formular gewählt und noch nicht gespeichert sind", async () => {
    const gespeichert = await abschlag([zu19(100_000)]);
    const angehakt = await abschlag([zu19(50_000), zu7(10_000)]);
    const beide = schlussInput([gespeichert.id, angehakt.id]);
    const { id, version } = await schlussEntwurf([gespeichert.id]);
    const gezeigt = async () => (await u.invoices.openAbschlaege(id)).flatMap((a) => a.rates);
    const vorher = await gezeigt();
    await korrektur(u, angehakt.id, [zu7(-5_000)], { datum: "2026-09-10" });

    await expect(u.invoices.updateDraft(actor, id, beide, version, undefined, vorher)).rejects.toThrow(/zwischenzeitlich geändert/);
    await expect(u.invoices.createDraft(actor, beide, {}, { gezeigt: vorher })).rejects.toThrow(/zwischenzeitlich geändert/);
    expect(await abzuege(id)).toEqual([[1900, -100_000]]);
    await u.invoices.updateDraft(actor, id, beide, version, undefined, await gezeigt());
    expect(await abzuege(id)).toEqual([
      [1900, -100_000],
      [1900, -50_000],
      [700, -5_000],
    ]);
  }, 60_000);

  it("bemerkt vor dem Festschreiben auch einen berichtigten Steuersatz bei gleichem Netto", async () => {
    const a = await abschlag([zu19(100_000)]);
    const gezeigt = (await u.invoices.openAbschlaege()).flatMap((o) => o.rates);
    await korrektur(u, a.id, [zu19(-100_000), zu7(100_000)], { datum: "2026-09-10" });
    await expect(u.invoices.createDraft(actor, schlussInput([a.id]), {}, { gezeigt })).rejects.toThrow(/zwischenzeitlich geändert/);
  }, 60_000);

  it.each(["einzelunternehmen", "gmbh"] as const)(
    "sperrt Korrekturen am abgezogenen Abschlag (%s)",
    async (rechtsform) => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist", rechtsform });
      const a = await abschlag([zu19(100_000), zu7(10_000)]);
      const vorher = await korrekturEntwurf(u, a.id, [zu7(-5_000)], { datum: "2026-10-06" });
      const s = await fest((await schlussEntwurf([a.id])).id);
      await expect(u.invoices.createCorrection(actor, a.id, "2026-10-06")).rejects.toThrow(/Storniere zuerst die Schlussrechnung/);
      await expect(fest(vorher.id)).rejects.toThrow(/Storniere zuerst die Schlussrechnung/);

      // Nach dem Storno zählt die Korrektur für die nächste Schlussrechnung
      await u.invoices.cancelInvoice(actor, s.id, "2026-10-07");
      await fest(vorher.id);
      const neu = await schlussEntwurf([a.id]);
      expect(neu.gross).toBe(232_650);
      // Die GmbH hat die Leistung schon gebucht, ihr Ersatz darf keine Beträge ändern (advance-procedure.ts, #750)
      if (rechtsform === "gmbh") await expect(fest(neu.id)).rejects.toThrow(/Korrektur ist vor einem Ersatz fachlich zu klären/);
      else expect((await fest(neu.id)).gross).toBe(232_650);
    },
    60_000,
  );

  it("bietet eine vollständig berichtigte Abschlagsrechnung nicht mehr zum Abzug an", async () => {
    const a = await abschlag([zu19(100_000)]);
    const s = await schlussEntwurf([a.id]);
    await zahle(a.id, 119_000, "2026-09-05");
    await korrektur(u, a.id, [zu19(-100_000)], { datum: "2026-09-10" });
    expect(await u.invoices.openAbschlaege()).toEqual([]);
    expect(await u.invoices.abschlagLinks(a.id)).toMatchObject({ abziehbar: false });
    expect(await veraltet(s.id)).toBe(true);
    await expect(fest(s.id)).rejects.toThrow(/Abschlagsrechnung 2026-001 ist vollständig berichtigt/);
    await expect(schlussEntwurf([a.id])).rejects.toThrow(/Abschlagsrechnung 2026-001 ist vollständig berichtigt/);
  }, 60_000);

  it("lässt eine vollständig berichtigte Abschlagsrechnung auch beim Angebot weg", async () => {
    const angebot = async () => {
      const { contactId, lines } = draftInput(u, [zu19(300_000)], {});
      const kopf = { issueDate: "2026-08-01", validUntil: "2026-12-31", serviceFrom: null, serviceTo: null, intro: "", note: "" };
      const entwurf = await u.invoices.createQuoteDraft(actor, { ...kopf, contactId, lines });
      return (await u.invoices.finalizeQuote(actor, entwurf.id)).id;
    };
    const abschlagZu = async (quoteId: string, minderung: number) => {
      const input = { ...draftInput(u, [zu19(100_000)], { datum: "2026-09-01" }), serviceFrom: null, variant: "abschlag" as const, quoteId };
      const a = await fest((await u.invoices.createDraft(actor, input)).id);
      await zahle(a.id, 119_000, "2026-09-05");
      await korrektur(u, a.id, [zu19(-minderung)], { datum: "2026-09-10" });
      return a.id;
    };
    const abschlaege = async (quoteId: string) => finalAbschlaege((await u.invoices.getQuote(quoteId))!.billing).map((b) => [b.id, b.rest]);

    // Die Schlussrechnung verlangt nur den Abschlag, von dem etwas übrig ist
    const mitZwei = await angebot();
    await abschlagZu(mitZwei, 100_000);
    const teils = await abschlagZu(mitZwei, 20_000);
    expect(await abschlaege(mitZwei)).toEqual([[teils, 95_200]]);
    expect((await fest((await u.invoices.quoteToInvoice(actor, mitZwei, "2026-10-05", "schluss")).id)).gross).toBe(357_000 - 95_200);

    // Ohne einen solchen Abschlag rechnet eine Rechnung das ganze Angebot ab
    const mitEiner = await angebot();
    await abschlagZu(mitEiner, 100_000);
    expect(await abschlaege(mitEiner)).toEqual([]);
    expect((await fest((await u.invoices.quoteToInvoice(actor, mitEiner, "2026-10-05")).id)).gross).toBe(357_000);
  }, 60_000);

  /** Erlöse je Konto und Kostenstelle, ohne ausgeglichene */
  const erloeseJeKost1 = async () =>
    (
      await u.sql<{ account: string; kost1: string | null; betrag: number }[]>`
        select account, kost1, sum(credit - debit)::int as betrag from journal_lines
        where account in ${u.sql([ACCOUNTS[u.kr].erloese[1900], ACCOUNTS[u.kr].erloese[700]])}
        group by account, kost1 having sum(credit - debit) <> 0 order by account, kost1`
    ).map((r) => [r.account, r.kost1, r.betrag]);

  async function schlussMitProjekt(abschlagId: string, kost1: string, zeilen = [zu19(200_000), zu7(20_000)], art?: Parameters<typeof schlussInput>[2]) {
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const projekt = await createCostCenter(actor, { dimension: "kost1", code: kost1, name: "Projekt" });
    const input = schlussInput([abschlagId], zeilen, art);
    return fest((await u.invoices.createDraft(actor, { ...input, lines: input.lines.map((l) => ({ ...l, kost1Id: projekt })) })).id);
  }

  it("Bilanz: die Kostenstelle trägt nach der Schlussrechnung genau die Leistung", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform: "gmbh" });
    const a = await berichtigtUndBezahlt([zu19(100_000), zu7(10_000)], [zu7(-5_000)]);
    await schlussMitProjekt(a.id, "BILANZ");
    expect(await erloeseJeKost1()).toEqual([
      ["8300", "BILANZ", 20_000],
      ["8400", "BILANZ", 200_000],
    ]);
    await ohneAbweichung(u);
  }, 60_000);

  it("Bilanz: der Steuersatz des Abschlags ist erst nach der Leistung berichtigt", async () => {
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll", rechtsform: "gmbh" });
    const a = await abschlag([zu19(100_000)]);
    await zahle(a.id, 119_000, "2026-09-05");
    // Leistung am 05.10., Korrektur am 07.10., Schlussrechnung am 10.10.
    await korrektur(u, a.id, [zu19(-100_000), zu7(100_000)], { datum: "2026-10-07" });
    const s = await schlussMitProjekt(a.id, "SATZ", [zu7(300_000)], { datum: "2026-10-10", leistung: "2026-10-05" });
    expect(await abzuege(s.id)).toEqual([[700, -100_000]]);
    expect(await erloeseJeKost1()).toEqual([["4300", "SATZ", 300_000]]);
    await ohneAbweichung(u);
  }, 60_000);

  it("EÜR: die Kostenstelle trägt den Rest der Leistung, das Storno nimmt ihn genau zurück", async () => {
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll" });
    const a = await berichtigtUndBezahlt([zu19(100_000), zu7(10_000)], [zu7(-5_000)]);
    const vorher = await erloeseJeKost1();
    const s = await schlussMitProjekt(a.id, "EUER");
    expect((await erloeseJeKost1()).filter(([, kost1]) => kost1)).toEqual([
      ["4300", "EUER", 15_000],
      ["4400", "EUER", 100_000],
    ]);
    await u.invoices.cancelInvoice(actor, s.id, "2026-10-07");
    expect(await erloeseJeKost1()).toEqual(vorher);
    await ohneAbweichung(u);
  }, 60_000);
});
