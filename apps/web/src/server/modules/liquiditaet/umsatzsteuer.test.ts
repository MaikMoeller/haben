import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { ACTOR, dkbCsv, firma, kunde } from "./test-liquiditaet.ts";

/*
 * Umsatzsteuer der noch nicht abgegebenen Zeiträume in der Liquiditätsvorschau (#1381) gegen Postgres: gebucht plus die
 * Steuer der erwarteten Posten. Bei Ist kommt die Steuer der offenen Rechnung aus dem Posten, bei Soll ist sie schon
 * gebucht; beide Wege ergeben dieselbe Zahllast. Monatlich mit Dauerfrist und Sondervorauszahlung (SKR03, Ist),
 * vierteljährlich ohne (SKR04, Soll). Eine angemeldete, nicht gezahlte Sondervorauszahlung bleibt nach ihrem Termin stehen,
 * wenn er nach dem ersten Bankumsatz liegt.
 */

describe.skipIf(!testDatabaseUrl)("Liquiditätsvorschau: Umsatzsteuer (Postgres)", () => {
  let sql: postgres.Sql;
  let bank: typeof import("../bank/index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let vorschau: typeof import("./vorschau.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("../bank/index.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    vorschau = await import("./vorschau.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function rechnung(contactId: string, net: number, issueDate: string) {
    const draft = await invoices.createDraft(ACTOR, {
      contactId,
      issueDate,
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Std." as const, unitPrice: net, taxRate: 1900 as const }],
    });
    return invoices.finalizeInvoice(ACTOR, draft.id, kleinunternehmerStand);
  }

  /** 1.190 € am 10.11. bezahlt, 2.380 € offen und fällig am 30.11. */
  async function rechnungen() {
    const contactId = await kunde(contacts);
    const bezahlt = await rechnung(contactId, 100_000, "2026-11-02");
    await rechnung(contactId, 200_000, "2026-11-16");
    await bank.importStatement(ACTOR, dkbCsv([["10.11.26", "Nordwerk", "Rechnung", "1.190,00"]]), null);
    const [tx] = await sql<{ id: string }[]>`select id from bank_transactions`;
    await bank.allocate(ACTOR, { kind: "invoice", transactionId: tx!.id, invoiceId: bezahlt.id, amount: 119_000 });
  }

  const steuerposten = (bericht: Awaited<ReturnType<typeof vorschau.liquiditaetsvorschau>>) =>
    bericht.vorschau.zeitraeume
      .flatMap((z) => z.posten)
      .filter((p) => p.quelle.art === "umsatzsteuer" || p.quelle.art === "sondervorauszahlung")
      .map((p) => [p.datum, p.richtung, p.betrag, p.sicherheit, p.text]);

  it("monatlich mit Dauerfrist (SKR03, Ist): Zahllast einen Monat später, Sondervorauszahlung im Februar, Anrechnung im Dezember", async () => {
    await firma(sql, { kontenrahmen: "SKR03", versteuerung: "ist" });
    await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, 'monatlich')`;
    await sql`insert into vat_extensions (year, active, sondervorauszahlung) values (2026, true, 110000)`;
    await rechnungen();

    const bericht = await vorschau.liquiditaetsvorschau("2026-11-20", "6m");
    expect(steuerposten(bericht)).toEqual([
      // 190 € gebucht (Zahlung am 10.11.) plus 380 € aus der offenen Rechnung, Eingang am 30.11.; 10.01.2027 ist ein Sonntag
      ["2027-01-11", "aus", 57_000, "geschaetzt", "Umsatzsteuer November 2026"],
      // Dezember: noch nichts gebucht, die Sondervorauszahlung 2026 wird angerechnet (Kz 39)
      ["2027-02-10", "ein", 110_000, "geschaetzt", "Umsatzsteuer Dezember 2026"],
      // Für 2027 noch nicht angemeldet: geschätzt wie 2026
      ["2027-02-10", "aus", 110_000, "geschaetzt", "Sondervorauszahlung 2027"],
    ]);
    // Die offene Rechnung steht selbst als Eingang daneben
    expect(bericht.vorschau.eingaenge).toBe(238_000 + 110_000);
  }, 30_000);

  // § 48 Abs. 1 Satz 1, 4 und 5 UStDV: im ersten Jahr zum Termin der ersten Voranmeldung, hier für November (#2648)
  it("Gründung im November (SKR04, Soll): Sondervorauszahlung zum 10.12., nicht zum 10. Februar davor", async () => {
    await firma(sql, { kontenrahmen: "SKR04", versteuerung: "soll" });
    await sql`update company set founded_on = '2026-11-02'`;
    await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, 'monatlich')`;
    await sql`insert into vat_extensions (year, active, sondervorauszahlung) values (2026, true, 110000)`;
    const svz = (await vorschau.liquiditaetsvorschau("2026-11-20", "4w")).vorschau.zeitraeume
      .flatMap((z) => z.posten)
      .filter((p) => p.quelle.art === "sondervorauszahlung")
      .map((p) => [p.datum, p.betrag, p.sicherheit, p.text]);
    expect(svz).toEqual([["2026-12-10", 110_000, "fest", "Sondervorauszahlung 2026"]]);
  }, 30_000);

  it.each([
    ["einzelunternehmen", "SKR03", "ist"],
    ["einzelunternehmen", "SKR04", "soll"],
    ["gmbh", "SKR04", "ist"],
  ] as const)(
    "überfällige Sondervorauszahlung (%s, %s, %s): ab dem ersten Umsatz der Konten im Bestand, bis sie gezahlt ist",
    async (rechtsform, kontenrahmen, versteuerung) => {
      await firma(sql, { rechtsform, kontenrahmen, versteuerung });
      await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, 'monatlich')`;
      await sql`insert into vat_extensions (year, active, sondervorauszahlung) values (2026, true, 110000), (2027, true, 130000)`;
      const svz = async (optionen?: { ueberfaellige: boolean }) =>
        (await vorschau.liquiditaetsvorschau("2027-02-15", "4w", optionen)).vorschau.zeitraeume
          .flatMap((z) => z.posten)
          .filter((p) => p.quelle.art === "sondervorauszahlung")
          .map((p) => [p.datum, p.betrag, p.sicherheit, p.ueberfaellig ?? false, p.faellig ?? null]);

      // Ohne Bankumsätze lässt sich „nicht gezahlt“ nicht erkennen
      expect(await svz()).toEqual([]);
      await bank.importStatement(ACTOR, dkbCsv([["05.01.27", "Nordwerk", "Rechnung", "100,00"]]), null);
      // Privat- und Rücklagekonten zählen nicht zum Bestand und auch nicht für den Beginn der Bankdaten
      for (const zweck of ["privat", "ruecklage"]) {
        await sql`update bank_accounts set purpose = ${zweck}`;
        expect(await svz()).toEqual([]);
      }
      await sql`update bank_accounts set purpose = 'geschaeft'`;
      // Fällig am 10.02., heute der 15.: steht heute, fest, als überfällig; der Schalter für Forderungen lässt sie stehen
      expect(await svz()).toEqual([["2027-02-15", 130_000, "fest", true, "2027-02-10"]]);
      expect(await svz({ ueberfaellige: false })).toEqual([["2027-02-15", 130_000, "fest", true, "2027-02-10"]]);

      await bank.importStatement(ACTOR, dkbCsv([["12.02.27", "Finanzamt Regensburg", "Sondervorauszahlung 2027", "-1.300,00"]], "svz.csv"), null);
      const [tx] = await sql<{ id: string }[]>`select id from bank_transactions where amount = -130000`;
      await bank.allocate(ACTOR, { kind: "sondervorauszahlung", transactionId: tx!.id, amount: -130_000 });
      expect(await svz()).toEqual([]);
    },
    30_000,
  );

  it.each(["einzelunternehmen", "gmbh"] as const)(
    "nichts abgegeben (%s, SKR04, Soll): die Zeiträume ab dem ersten Buchungsmonat stehen darin, wie bei den Fristen (#2103)",
    async (rechtsform) => {
      await firma(sql, { rechtsform, kontenrahmen: "SKR04", versteuerung: "soll" });
      await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, 'monatlich')`;
      // Erste Buchung im September; vorher begann die Vorschau ohne Abgabe in Haben beim zuletzt abgelaufenen Zeitraum (Oktober)
      await rechnung(await kunde(contacts), 100_000, "2026-09-15");

      const texte = steuerposten(await vorschau.liquiditaetsvorschau("2026-11-20", "6m")).map(([, richtung, betrag, , text]) => [text, richtung, betrag]);
      expect(texte).toContainEqual(["Umsatzsteuer September 2026", "aus", 19_000]);
      expect(texte.some(([text]) => text === "Umsatzsteuer August 2026")).toBe(false);
    },
    30_000,
  );

  it.each([
    ["SKR03", "ist", 19_000],
    ["SKR04", "soll", 57_000],
  ] as const)(
    "erste Voranmeldung aus Haben erst Dezember (%s, %s): nur Überfälliges davor fehlt, die Zahlung für November steht bis zum 10.12. (#3662)",
    async (kontenrahmen, versteuerung, november) => {
      await firma(sql, { kontenrahmen, versteuerung });
      await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, 'monatlich')`;
      await rechnung(await kunde(contacts), 100_000, "2026-09-15");
      await rechnungen();
      const vorDezember = async (heute: string) =>
        steuerposten(await vorschau.liquiditaetsvorschau(heute, "4w"))
          .filter(([, , , , text]) => text !== "Umsatzsteuer Dezember 2026")
          .map(([datum, , betrag, , text]) => [datum, betrag, text]);

      await sql`update company set erste_voranmeldung = '2026-12'`;
      expect(await vorDezember("2026-12-05")).toEqual([["2026-12-10", november, "Umsatzsteuer November 2026"]]);
      expect(await vorDezember("2026-12-10")).toEqual([["2026-12-10", november, "Umsatzsteuer November 2026"]]);
      expect(await vorDezember("2026-12-11")).toEqual([]);
    },
    30_000,
  );

  it("erste Buchung mitten im Quartal: das überfällige Quartal bleibt stehen, es zählt sein letzter Monat (#3662)", async () => {
    await firma(sql, { kontenrahmen: "SKR04", versteuerung: "soll" });
    await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, 'vierteljaehrlich')`;
    await rechnung(await kunde(contacts), 100_000, "2026-05-15");
    const zeilen = steuerposten(await vorschau.liquiditaetsvorschau("2026-10-05", "4w")).map(([datum, , betrag, , text]) => [datum, betrag, text]);
    expect(zeilen).toContainEqual(["2026-10-05", 19_000, "Umsatzsteuer 2. Quartal 2026"]);
  }, 30_000);

  it("vierteljährlich ohne Dauerfrist (SKR04, Soll): die Steuer ist mit der Rechnung gebucht", async () => {
    await firma(sql, { kontenrahmen: "SKR04", versteuerung: "soll" });
    await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, 'vierteljaehrlich')`;
    await rechnungen();

    const bericht = await vorschau.liquiditaetsvorschau("2026-11-20", "6m");
    expect(steuerposten(bericht)).toEqual([["2027-01-11", "aus", 57_000, "geschaetzt", "Umsatzsteuer 4. Quartal 2026"]]);
  }, 30_000);

  it.each(["einzelunternehmen", "gmbh"] as const)(
    "Soll, Rechnung im November für Leistung im Dezember (%s, SKR04): die Steuer steht in der Vorschau",
    async (rechtsform) => {
      await firma(sql, { rechtsform, kontenrahmen: "SKR04", versteuerung: "soll" });
      await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, 'monatlich')`;
      const contactId = await kunde(contacts);
      const draft = await invoices.createDraft(ACTOR, {
        contactId,
        issueDate: "2026-11-16",
        serviceFrom: "2026-12-01",
        serviceTo: "2026-12-31",
        paymentTermDays: 14,
        format: "zugferd",
        note: "",
        lines: [{ description: "Wartung Dezember", quantity: 1000, unit: "Psch." as const, unitPrice: 100_000, taxRate: 1900 as const }],
      });
      await invoices.finalizeInvoice(ACTOR, draft.id, kleinunternehmerStand);

      const bericht = await vorschau.liquiditaetsvorschau("2026-11-20", "6m");
      // Entsteht mit dem Ende der Leistung im Dezember (§ 13 Abs. 1 Nr. 1 Buchst. a Satz 1 UStG) oder, kommt das Geld
      // vorher, mit dem Zahlungseingang (Satz 4); in einem der beiden Zeiträume steht sie
      const steuer = steuerposten(bericht).reduce((s, [, richtung, betrag]) => s + (richtung === "aus" ? (betrag as number) : -(betrag as number)), 0);
      expect(steuer).toBe(19_000);
    },
    30_000,
  );
});
