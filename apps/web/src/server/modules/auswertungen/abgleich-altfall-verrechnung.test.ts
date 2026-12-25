import { ACCOUNTS } from "@haben/core";
import { describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, firma, umgebung, umsatz } from "./test-korrektur-ausbuchung.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

// Der Rechenweg vor #3820: Der Anzahlungsplan verteilte Zahlungen ohne den Mix nach Verrechnungen. Nur für Altfälle an.
const alt = vi.hoisted(() => ({ an: false }));
vi.mock("../rechnungen/verrechnung-steuermix.ts", async (original) => {
  const modul = await original<typeof import("../rechnungen/verrechnung-steuermix.ts")>();
  return {
    ...modul,
    mixNachVerrechnungen: (...args: Parameters<typeof modul.mixNachVerrechnungen>) =>
      alt.an && new Error().stack!.includes("advance-payments.ts") ? Promise.resolve(new Map()) : modul.mixNachVerrechnungen(...args),
  };
});

/*
 * Altfall aus #3820: Eine Zahlung nach einer Verrechnung ist noch mit dem alten Mix gebucht. Der Abgleich nennt ihn, die
 * nächste Änderung an der Rechnung berichtigt ihn mit, danach nennt der Abgleich nichts mehr; nur eine Zahlung im
 * abgeschlossenen Jahr nennt er weiter. Ohne Änderung bucht Haben nichts um. Rechnung 1.000,00 € zu 19 % und 100,00 € zu
 * 7 %; die 7-%-Position kommt zurück und ist verrechnet, offen bleiben 1.190,00 €.
 */
describe.skipIf(!testDatabaseUrl)("Altfall: Zahlung nach Verrechnung mit dem alten Mix gebucht (Postgres)", () => {
  const u = umgebung();

  const zeile = (description: string, unitPrice: number, taxRate: 1900 | 700) => ({ description, quantity: 1000, unit: "Psch.", unitPrice, taxRate });

  async function verrechneteRechnung(art: { abschlag?: boolean; jahr?: number } = {}) {
    const jahr = art.jahr ?? 2026;
    const tag = art.abschlag ? null : `${jahr}-01-10`;
    const entwurf = await u.invoices.createDraft(actor, {
      ...(art.abschlag ? { variant: "abschlag" as const, advanceType: "anzahlung" as const } : {}),
      contactId: u.contactId,
      issueDate: `${jahr}-01-10`,
      serviceFrom: tag,
      serviceTo: tag,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [zeile("Beratung", 100_000, 1900), zeile("Buch", 10_000, 700)],
    });
    const rechnung = await u.invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
    const korrektur = await u.invoices.createCorrection(actor, rechnung.id, `${jahr}-02-10`);
    const { draftInputOf } = await import("../rechnungen/external-reference.ts");
    const geladen = (await u.invoices.getInvoice(korrektur.id))!;
    const eingabe = draftInputOf(geladen.invoice, geladen.lines);
    await u.invoices.updateDraft(actor, korrektur.id, { ...eingabe, lines: [{ ...eingabe.lines.find((z) => z.taxRate === 700)!, unitPrice: -10_000 }] });
    const final = await u.invoices.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    const { settleInvoices } = await import("../rechnungen/verrechnung.ts");
    await settleInvoices(actor, { invoiceId: rechnung.id, counterInvoiceId: final.id, amount: 10_700, date: `${jahr}-02-11`, note: "Verrechnung" });
    return rechnung.id;
  }

  async function zahlen(invoiceId: string, betrag: number, datum: string) {
    const transactionId = await umsatz(u, betrag, datum);
    await u.bank.allocate(actor, { kind: "invoice", transactionId, invoiceId, amount: betrag });
  }

  /** Zahlung, gebucht wie vor #3820 */
  async function altZahlung(invoiceId: string, { betrag = 119_000, skonto = false, datum = "2026-03-05" } = {}) {
    alt.an = true;
    if (skonto) await u.bank.allocateWithRest(actor, { transactionId: await umsatz(u, betrag, datum), target: { kind: "invoice", invoiceId }, rest: "skonto" });
    else await zahlen(invoiceId, betrag, datum);
    alt.an = false;
  }

  async function aufheben(invoiceId: string) {
    const [zuordnung] = await u.sql`select id from allocations where invoice_id = ${invoiceId}`;
    await u.bank.reverseAllocation(actor, zuordnung!.id as string, "2026-05-10");
  }

  async function schlussrechnung(abschlagId: string) {
    const entwurf = await u.invoices.createDraft(actor, {
      contactId: u.contactId,
      issueDate: "2026-04-20",
      serviceFrom: "2026-04-20",
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      variant: "schluss",
      deducts: [abschlagId],
      lines: [zeile("Gesamtleistung", 300_000, 1900)],
    });
    await u.invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
  }

  /** Saldo (Haben minus Soll) je Konto, auch über einen Wechsel des Kontenrahmens; mit `ab` nur Buchungen ab diesem Tag */
  async function salden(ab = "2000-01-01") {
    const rows = await u.sql`select e.kontenrahmen, l.account, sum(l.credit - l.debit)::int as saldo from journal_lines l
      join journal_entries e on e.id = l.entry_id where e.date >= ${ab} group by 1, 2`;
    const saldo = (konto: (kr: "SKR03" | "SKR04") => string) =>
      rows.reduce((summe, r) => (r.account === konto(r.kontenrahmen) ? summe + Number(r.saldo) : summe), 0);
    return {
      ust19: saldo((kr) => ACCOUNTS[kr].ust[1900]),
      ust7: saldo((kr) => ACCOUNTS[kr].ust[700]),
      nichtFaellig19: saldo((kr) => ACCOUNTS[kr].ustNichtFaellig[1900]),
      nichtFaellig7: saldo((kr) => ACCOUNTS[kr].ustNichtFaellig[700]),
      anzahlungen: saldo((kr) => ACCOUNTS[kr].erhalteneAnzahlungen),
    };
  }

  async function befunde(jahr = 2026) {
    const { verrechneteSteuerumbuchungen } = await import("./abgleich-steuerumbuchung.ts");
    const { db } = await import("../../db/index.ts");
    return (await verrechneteSteuerumbuchungen(jahr, db)).map((z) => [z.zeitraum, Number(z.schluessel!.split(":").at(-1)), z.journal, z.vorgang]);
  }
  const altfall = (monat = "2026-03") => [
    [monat, 1900, 17_433, 19_000],
    [monat, 700, 642, 0],
  ];
  const buchungen = async () => Number((await u.sql`select count(*) as n from journal_entries`)[0]!.n);

  for (const kontenrahmen of ["SKR03", "SKR04"] as const) {
    it(`Ist, Zahlung aufheben (${kontenrahmen}): keine Steuer ohne Geld`, { timeout: 60_000 }, async () => {
      await firma(u, { kontenrahmen, versteuerung: "ist" });
      const id = await verrechneteRechnung();
      await altZahlung(id);
      expect(await befunde()).toEqual(altfall());
      await aufheben(id);
      // Kein Geld vereinnahmt: keine fällige Steuer (§ 13 Abs. 1 Nr. 1 Buchst. b UStG)
      expect(await salden()).toMatchObject({ ust19: 0, ust7: 0, nichtFaellig19: 19_000, nichtFaellig7: 0 });
      expect(await befunde()).toEqual([]);
    });

    it(`Soll, Zahlung mit Skonto aufheben (${kontenrahmen}): wieder die volle Steuer`, { timeout: 60_000 }, async () => {
      await firma(u, { kontenrahmen, versteuerung: "soll" });
      const id = await verrechneteRechnung();
      await altZahlung(id, { betrag: 116_620, skonto: true });
      expect(await befunde()).toEqual([
        ["2026-03", 1900, -348, -380],
        ["2026-03", 700, -13, 0],
      ]);
      await aufheben(id);
      expect(await salden()).toMatchObject({ ust19: 19_000, ust7: 0, nichtFaellig19: 0, nichtFaellig7: 0 });
      expect(await befunde()).toEqual([]);
    });

    // Umsatzsteuer 7 % nach der Schlussrechnung ist hier nicht geprüft: Sie zieht die berichtigte Abschlagsrechnung noch
    // ungekürzt ab (#3861), auch ohne Altfall.
    for (const rechtsform of ["einzelunternehmen", "gmbh"] as const)
      it(`Soll, Schlussrechnung nach Anzahlung (${kontenrahmen}, ${rechtsform}): Steuer auf 3.000,00 €`, { timeout: 60_000 }, async () => {
        await firma(u, { kontenrahmen, versteuerung: "soll", rechtsform });
        const id = await verrechneteRechnung({ abschlag: true });
        await altZahlung(id);
        expect(await befunde()).toEqual(altfall());
        await schlussrechnung(id);
        expect(await salden()).toMatchObject({ ust19: 57_000, anzahlungen: 0 });
        expect(await befunde()).toEqual([]);
      });
  }

  it("bucht im Monat der alten Zahlung um, nicht im Monat der Änderung", { timeout: 60_000 }, async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const id = await verrechneteRechnung();
    await altZahlung(id, { betrag: 50_000 });
    await zahlen(id, 69_000, "2026-06-05");
    expect(await salden()).toMatchObject({ ust19: 19_000, ust7: 0, nichtFaellig19: 0, nichtFaellig7: 0 });
    // 690,00 € brutto zu 19 % (§ 13 Abs. 1 Nr. 1 Buchst. b UStG): 110,17 €
    expect(await salden("2026-06-01")).toMatchObject({ ust19: 11_017, ust7: 0 });
    expect(await befunde()).toEqual([]);
  });

  it("bucht ohne Änderung an der Rechnung nichts um", { timeout: 60_000 }, async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    await altZahlung(await verrechneteRechnung());
    const vorher = await buchungen();
    const andere = await verrechneteRechnung();
    await zahlen(andere, 119_000, "2026-04-05");
    expect(await befunde()).toEqual(altfall());
    const [umgebucht] = await u.sql`select count(*) as n from journal_entries where date = '2026-03-05'`;
    expect(Number(umgebucht!.n)).toBe(2);
    expect(await buchungen()).toBeGreaterThan(vorher);
  });

  describe("Zahlung im abgeschlossenen Jahr", () => {
    const abschliessen = (jahr: number) => u.sql`insert into year_closings (year) values (${jahr})`;

    it("bleibt genannt, das Aufheben bleibt gesperrt", { timeout: 60_000 }, async () => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
      const id = await verrechneteRechnung({ jahr: 2025 });
      await altZahlung(id, { datum: "2025-03-05" });
      await abschliessen(2025);
      await expect(aufheben(id)).rejects.toThrow("abgeschlossenen Jahr 2025");
      expect(await befunde(2025)).toEqual(altfall("2025-03"));
    });

    for (const rechtsform of ["einzelunternehmen", "gmbh"] as const)
      it(`berichtigt mit der Schlussrechnung im offenen Jahr (${rechtsform})`, { timeout: 60_000 }, async () => {
        await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform });
        const id = await verrechneteRechnung({ abschlag: true, jahr: 2025 });
        await altZahlung(id, { datum: "2025-03-05" });
        await abschliessen(2025);
        await schlussrechnung(id);
        expect(await salden()).toMatchObject({ ust19: 57_000, anzahlungen: 0 });
        // Die Steuer gehört ins Jahr der Zahlung (§ 16 Abs. 1 UStG): 2025 bleibt falsch erklärt
        expect(await befunde(2025)).toEqual(altfall("2025-03"));
        expect(await befunde(2026)).toEqual([]);
      });

    it("berichtigt mit der nächsten Zahlung und bucht danach nichts mehr hin und her", { timeout: 60_000 }, async () => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
      const id = await verrechneteRechnung({ jahr: 2025 });
      await altZahlung(id, { betrag: 50_000, datum: "2025-03-05" });
      await abschliessen(2025);
      await zahlen(id, 30_000, "2026-03-05");
      const maerz = await salden("2026-01-01");
      await zahlen(id, 39_000, "2026-06-05");
      expect(await salden()).toMatchObject({ ust19: 19_000, ust7: 0, nichtFaellig19: 0, nichtFaellig7: 0 });
      // 390,00 € brutto zu 19 %: 62,27 €; die Berichtigung aus 2025 bleibt im März
      expect(await salden("2026-06-01")).toMatchObject({ ust19: 6_227, ust7: 0 });
      expect((await salden("2026-01-01")).ust19 - maerz.ust19).toBe(6_227);
      // 500,00 € brutto zu 19 %: 79,83 €
      expect(await befunde(2025)).toEqual([
        ["2025-03", 1900, 7_324, 7_983],
        ["2025-03", 700, 270, 0],
      ]);
      expect(await befunde(2026)).toEqual([]);
    });

    it("nennt nach der Berichtigung im offenen Jahr einmal, was für die alte Erklärung zu klären ist", { timeout: 60_000 }, async () => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
      const id = await verrechneteRechnung({ jahr: 2025 });
      await altZahlung(id, { betrag: 50_000, datum: "2025-03-05" });
      await abschliessen(2025);
      const { abgleichJahr } = await import("./abgleich.ts");
      const hinweise = async (jahr: number) =>
        (await abgleichJahr(jahr, "2026-12-23", undefined, new Map())).hinweise.filter((h) => h.includes("§ 16 Abs. 1 UStG"));
      expect(await hinweise(2025)).toEqual([]);
      await zahlen(id, 30_000, "2026-03-05");
      expect(await hinweise(2025)).toEqual([expect.stringMatching(/Umsatzsteuererklärung 2025.*nicht zusätzlich in der neuen Voranmeldung/)]);
      expect(await hinweise(2026)).toEqual([]);
    });
  });

  it("berichtigt nach einem Wechsel des Kontenrahmens", { timeout: 60_000 }, async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const id = await verrechneteRechnung({ abschlag: true, jahr: 2025 });
    await altZahlung(id, { datum: "2025-03-05" });
    await u.sql`update company set kontenrahmen = 'SKR04'`;
    await schlussrechnung(id);
    expect(await salden()).toMatchObject({ ust19: 57_000, anzahlungen: 0 });
    expect(await befunde(2026)).toEqual([]);
  });
});
