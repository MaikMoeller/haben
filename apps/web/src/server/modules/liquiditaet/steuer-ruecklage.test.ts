import { addDays, kalenderjahr } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { ACTOR, dkbCsv, firma, kunde } from "./test-liquiditaet.ts";

/*
 * Steuer-Rücklage (#1629) gegen Postgres: Gewinn aus der Gewinnermittlung, zugeordnete Zahlungen des laufenden Jahres, die
 * offene Umsatzsteuer der Übersicht und die Steuer- und Rücklagekonten. SKR03 mit Ist und SKR04 mit Soll, monatlich und
 * vierteljährlich, mit und ohne Dauerfristverlängerung.
 */

const HEUTE = "2026-11-20";

describe.skipIf(!testDatabaseUrl)("Steuer-Rücklage (Postgres)", () => {
  let sql: postgres.Sql;
  let bank: typeof import("../bank/index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let umsatzsteuer: typeof import("../umsatzsteuer/index.ts");
  let bericht: typeof import("./steuer-ruecklage.ts")["steuerRuecklageBericht"];

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("../bank/index.ts");
    invoices = await import("../rechnungen/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
    umsatzsteuer = await import("../umsatzsteuer/index.ts");
    bericht = (await import("./steuer-ruecklage.ts")).steuerRuecklageBericht;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  let auszug = 0;
  /** Ein Umsatz auf dem Geschäftskonto; Rückgabe ist seine ID */
  async function umsatz(datum: string, text: string, cent: number): Promise<string> {
    const [jahr, monat, tag] = datum.split("-") as [string, string, string];
    const betrag = (cent / 100).toFixed(2).replace(".", ",");
    auszug += 1;
    await bank.importStatement(ACTOR, dkbCsv([[`${tag}.${monat}.${jahr.slice(2)}`, text, `${text} ${auszug}`, betrag]], `auszug-${auszug}.csv`), null);
    const [tx] = await sql<{ id: string }[]>`select id from bank_transactions where purpose = ${`${text} ${auszug}`}`;
    return tx!.id;
  }

  async function rechnung(contactId: string, netto: number, datum: string, bezahltAm: string | null) {
    const entwurf = await invoices.createDraft(ACTOR, {
      contactId,
      issueDate: datum,
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Std." as const, unitPrice: netto, taxRate: 1900 as const }],
    });
    const { id, gross } = await invoices.finalizeInvoice(ACTOR, entwurf.id, kleinunternehmerStand);
    if (bezahltAm) await bank.allocate(ACTOR, { kind: "invoice", transactionId: await umsatz(bezahltAm, "Nordwerk", gross), invoiceId: id, amount: gross });
  }

  async function steuer(art: "est" | "soli" | "kist" | "gewst", jahr: number, cent: number, posten: "steuer" | "saeumnis" = "steuer") {
    const transactionId = await umsatz("2026-09-10", "Finanzamt Regensburg", -cent);
    await bank.allocate(ACTOR, { kind: "steuer", transactionId, amount: -cent, steuer: { art, jahr, posten } });
    return transactionId;
  }

  const IBAN: Record<string, string> = {
    Steuern: "DE02100100100006820101",
    Tagesgeld: "DE75512108001245126199",
    Privat: "DE02120300000000202051",
    Notgroschen: "DE88100900001234567892",
  };

  async function konto(name: string, zweck: string, stand: number | null, datum = "2026-11-18") {
    const [k] = await sql<{ id: string }[]>`insert into bank_accounts (name, purpose, iban) values (${name}, ${zweck}, ${IBAN[name]!}) returning id`;
    await sql`insert into bank_imports (bank_account_id, filename, sha256, format, period_from, period_to, closing_balance, added, skipped)
      values (${k!.id}, ${`${name}.csv`}, ${Buffer.from(name).toString("hex").padEnd(64, "0").slice(0, 64)}, 'camt', '2026-11-01', ${datum}, ${stand}, 0, 0)`;
  }

  describe.each([
    { kontenrahmen: "SKR03", versteuerung: "ist", oktober: 38_000 },
    // Soll: die offene Rechnung vom 26.10. zählt schon im Oktober
    { kontenrahmen: "SKR04", versteuerung: "soll", oktober: 57_000 },
  ] as const)("$kontenrahmen, $versteuerung", ({ kontenrahmen, versteuerung, oktober }) => {
    /** Umsatzsteuer: 1.900 € im Februar, 950 € im September, dazu der Oktober; Voranmeldungen aus Haben ab September */
    async function betrieb(zeitraum: "monatlich" | "vierteljaehrlich", dauerfrist: boolean) {
      await firma(sql, { kontenrahmen, versteuerung, taxpayer: { ruecklageSatz: 3_000 } });
      await sql`update company set erste_voranmeldung = '2026-09'`;
      await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, ${zeitraum})`;
      await sql`insert into vat_extensions (year, active, sondervorauszahlung) values (2026, ${dauerfrist}, ${dauerfrist && zeitraum === "monatlich" ? 50_000 : null})`;
      const contactId = await kunde(stammdaten);
      await rechnung(contactId, 1_000_000, "2026-02-02", "2026-02-16");
      await rechnung(contactId, 500_000, "2026-09-07", "2026-09-21");
      await rechnung(contactId, 200_000, "2026-10-05", "2026-10-19");
      await rechnung(contactId, 100_000, "2026-10-26", null);
    }

    it.each([
      ["monatlich", false],
      ["monatlich", true],
      ["vierteljaehrlich", false],
      ["vierteljaehrlich", true],
    ] as const)(
      "%s, Dauerfrist %s: Anteil vom Gewinn und die Umsatzsteuer der Übersicht",
      async (zeitraum, dauerfrist) => {
        await betrieb(zeitraum, dauerfrist);
        const r = (await bericht(HEUTE))!;
        const monatlich = zeitraum === "monatlich";
        // Monatlich ist auch der September abgelaufen und nicht abgegeben
        const ust = monatlich ? 95_000 + oktober : 95_000;
        expect(r.umsatzsteuer).toEqual({
          betrag: ust,
          bis: { year: 2026, month: monatlich ? 10 : 9 },
          ohneVoranmeldung: (monatlich ? [9, 10] : []).map((month) => ({ year: 2026, month })),
          laufendAb: { year: 2026, month: monatlich ? 11 : 10 },
          befreitBis: null,
          befreit: false,
        });
        // Eingegangen sind 17.000 € netto; die EÜR zählt die 3.230 € Umsatzsteuer darauf als Einnahme
        expect(r.gewinn).toBe(2_023_000);
        expect(r.ergebnis).toEqual({ anteil: 606_900, einkommensteuer: 606_900, bedarf: 606_900 + ust, fehlt: null });
      },
      30_000,
    );

    it("abgegebene Voranmeldung: offen, was noch nicht gezahlt ist, dazu der Oktober", async () => {
      await betrieb("monatlich", false);
      // Abgabe jetzt: Vor dem Stichtag der offenen Posten (Migration 0138) wäre sie Altbestand
      const [abgabe] = await sql<{ id: string }[]>`insert into vat_returns (year, month, kz83, status, source, sent_at, locked_at)
        values (2026, 9, 95000, 'sent', 'manuell', now(), now()) returning id`;
      expect((await bericht(HEUTE))!.umsatzsteuer).toMatchObject({ betrag: 95_000 + oktober, ohneVoranmeldung: [] });

      const transactionId = await umsatz("2026-10-12", "Finanzamt Regensburg", -95_000);
      await bank.allocate(ACTOR, { kind: "ustva", transactionId, amount: -95_000, vatReturnId: abgabe!.id });
      expect((await bericht(HEUTE))!.umsatzsteuer).toMatchObject({ betrag: oktober, ohneVoranmeldung: [] });
    }, 30_000);

    it("Berichtigung im Entwurf: Die schon abgegebene Voranmeldung zählt nicht noch einmal", async () => {
      await betrieb("monatlich", false);
      await sql`update company set erste_voranmeldung = '2026-10'`;
      const [abgabe] = await sql<{ id: string }[]>`insert into vat_returns (year, month, kz83, status, source, sent_at, locked_at)
        values (2026, 10, ${oktober - 7_600}, 'sent', 'manuell', now(), now()) returning id`;
      expect((await bericht(HEUTE))!.umsatzsteuer.betrag).toBe(oktober - 7_600);
      await umsatzsteuer.createCorrection(ACTOR, { year: 2026, month: 10 });
      expect((await bericht(HEUTE))!.umsatzsteuer.betrag).toBe(oktober);
      // Die abgegebene bezahlt: Offen bleibt nur, was die Berichtigung dazubringt
      const transactionId = await umsatz("2026-11-10", "Finanzamt Regensburg", 7_600 - oktober);
      await bank.allocate(ACTOR, { kind: "ustva", transactionId, amount: 7_600 - oktober, vatReturnId: abgabe!.id });
      expect((await bericht(HEUTE))!.umsatzsteuer.betrag).toBe(7_600);
    }, 30_000);

    it("zieht nur zugeordnete Einkommensteuer, Soli und Kirchensteuer des laufenden Jahres ab", async () => {
      await betrieb("vierteljaehrlich", false);
      await steuer("est", 2026, 150_000);
      await steuer("soli", 2026, 8_000);
      const kist = await steuer("kist", 2026, 12_000);
      // Zählen nicht: Nachzahlung für 2024, Säumniszuschlag, Gewerbesteuer
      await steuer("est", 2024, 300_000);
      await steuer("est", 2026, 1_500, "saeumnis");
      await steuer("gewst", 2026, 40_000);
      expect(await bericht(HEUTE)).toMatchObject({ gezahlt: 170_000, ergebnis: { einkommensteuer: 606_900 - 170_000 } });

      const [zuordnung] = await sql<{ id: string }[]>`select id from allocations where transaction_id = ${kist}`;
      await bank.reverseAllocation(ACTOR, zuordnung!.id, "2026-11-06");
      expect(await bericht(HEUTE)).toMatchObject({ gezahlt: 158_000, ergebnis: { einkommensteuer: 606_900 - 158_000 } });
    }, 30_000);
  });

  describe("Konten und Angaben", () => {
    // Hängen nicht am Kontenrahmen und nicht an der Versteuerung
    beforeEach(() => firma(sql, { kontenrahmen: "SKR03", versteuerung: "ist", taxpayer: { ruecklageSatz: 3_000 } }));

    it("vergleicht mit Steuer- und Rücklagekonten; Geschäfts- und Privatkonto zählen nicht", async () => {
      await rechnung(await kunde(stammdaten), 1_000_000, "2026-02-02", "2026-02-16");
      // 30 % von 11.900 € sind 3.570 €, dazu 1.900 € Umsatzsteuer vom Februar, für den die Voranmeldung noch fehlt
      await konto("Steuern", "steuer", 200_000);
      await konto("Tagesgeld", "ruecklage", 100_000, "2026-11-10");
      await konto("Privat", "privat", 900_000);
      expect(await bericht(HEUTE)).toMatchObject({
        vorhanden: 300_000,
        konten: [
          { name: "Steuern", stand: 200_000, datum: "2026-11-18" },
          { name: "Tagesgeld", stand: 100_000, datum: "2026-11-10" },
        ],
        ergebnis: { bedarf: 547_000, fehlt: 247_000 },
      });
      await konto("Notgroschen", "ruecklage", 247_000);
      expect((await bericht(HEUTE))!.ergebnis!.fehlt).toBe(0);
    }, 30_000);

    it("ohne Steuer- oder Rücklagekonto oder ohne Kontostand kein Ergebnis", async () => {
      await konto("Privat", "privat", 900_000);
      expect(await bericht(HEUTE)).toMatchObject({ konten: [], vorhanden: null, ergebnis: { fehlt: null } });
      await konto("Steuern", "steuer", null);
      expect(await bericht(HEUTE)).toMatchObject({ konten: [{ name: "Steuern", stand: null }], vorhanden: null, ergebnis: { fehlt: null } });
    });

    it("speichert den Prozentsatz mit Audit; die persönlichen Angaben behalten ihn und er sie", async () => {
      await stammdaten.setRuecklageSatz(ACTOR, null);
      expect(await bericht(HEUTE)).toMatchObject({ satz: null, ergebnis: null, keineVorauszahlungen: false });

      await stammdaten.saveTaxpayer(ACTOR, { keineVorauszahlungen: true });
      await stammdaten.setRuecklageSatz(ACTOR, 3_250);
      expect(await bericht(HEUTE)).toMatchObject({ satz: 3_250, keineVorauszahlungen: true });
      const [audit] = await sql<{ actor: string; neu: { taxpayer: unknown } }[]>`select actor, new_value as neu from audit_log
        where table_name = 'company' order by id desc limit 1`;
      expect(audit).toMatchObject({ actor: ACTOR, neu: { taxpayer: { keineVorauszahlungen: true, ruecklageSatz: 3_250 } } });

      await stammdaten.saveTaxpayer(ACTOR, {});
      expect(await bericht(HEUTE)).toMatchObject({ satz: 3_250, keineVorauszahlungen: false });
    });

    it.each([
      ["der Prozentsatz", () => stammdaten.setRuecklageSatz(ACTOR, 4_000), { keineVorauszahlungen: true, ruecklageSatz: 4_000 }],
      ["die persönlichen Angaben", () => stammdaten.saveTaxpayer(ACTOR, {}), { ruecklageSatz: 5_000 }],
    ])("gleichzeitig gespeichert überschreibt %s nichts", async (_, speichern, danach) => {
      let freigeben!: () => void;
      const halten = new Promise<void>((r) => (freigeben = r));
      let gesperrt!: () => void;
      const steht = new Promise<void>((r) => (gesperrt = r));
      const andere = sql.begin(async (tx) => {
        await tx`update company set taxpayer = '{"keineVorauszahlungen": true, "ruecklageSatz": 5000}'`;
        gesperrt();
        await halten;
      });
      await steht;
      const eigene = speichern();
      await vi.waitFor(async () => {
        const [w] = await sql<{ n: number }[]>`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
        expect(w!.n).toBeGreaterThan(0);
      });
      freigeben();
      await Promise.all([andere, eigene]);
      expect((await stammdaten.loadCompany()).taxpayer).toEqual(danach);
    });

    it("belegt „Bisherige Vorauszahlung je Quartal“ im Antrag auf Herabsetzung mit der letzten Einkommensteuer-Zahlung vor", async () => {
      const { letzteEstVorauszahlung } = await import("../finanzamt/index.ts");
      const vorschlag = async () => letzteEstVorauszahlung(await stammdaten.loadCompany(), HEUTE);
      await steuer("soli", 2026, 8_000);
      await steuer("est", 2024, 300_000);
      expect(await vorschlag()).toBeNull();
      await steuer("est", 2026, 150_000);
      expect(await vorschlag()).toEqual({ betrag: 150_000, datum: "2026-09-10" });
      await stammdaten.saveTaxpayer(ACTOR, { keineVorauszahlungen: true });
      expect(await vorschlag()).toBeNull();
    }, 30_000);

    it("von der Voranmeldung befreit: sagt es dazu, ein einzelner Monat zählt nicht", async () => {
      // Seit über zwei Jahren: Dann ist kein Zeitraum mehr abgelaufen, und Haben zeigt in der Übersicht ersatzweise den Vormonat
      await sql`insert into vat_frequencies (year, from_month, frequency) values (2024, 1, 'keine')`;
      // Als Kleinunternehmer fällt keine Umsatzsteuer an, der Hinweis entfällt
      await sql`update company set kleinunternehmer = true`;
      expect((await bericht(HEUTE))!.umsatzsteuer).toMatchObject({ betrag: 0, laufendAb: null, befreit: false });
      await sql`update company set kleinunternehmer = false`;
      await rechnung(await kunde(stammdaten), 100_000, "2026-10-05", "2026-10-19");
      expect((await umsatzsteuer.ladeZahllast(HEUTE)).computedKz83).toBe(19_000);
      expect((await bericht(HEUTE))!.umsatzsteuer).toEqual({ betrag: 0, bis: null, ohneVoranmeldung: [], laufendAb: null, befreitBis: null, befreit: true });
    });

    it("ab diesem Jahr befreit: Der Dezember des Vorjahres zählt noch, ohne offenen Betrag nennt die Karte keinen Zeitraum", async () => {
      await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, 'monatlich'), (2027, 1, 'keine')`;
      expect((await bericht("2027-02-08"))!.umsatzsteuer).toMatchObject({ betrag: 0, bis: null });
      await rechnung(await kunde(stammdaten), 100_000, "2026-12-01", "2026-12-15");
      expect((await bericht("2027-01-08"))!.umsatzsteuer).toEqual({
        betrag: 19_000,
        bis: { year: 2026, month: 12 },
        ohneVoranmeldung: [],
        laufendAb: null,
        befreitBis: null,
        befreit: true,
      });
    }, 30_000);

    it("bilanzierend: Grundlage ist der steuerliche Bilanzgewinn", async () => {
      await sql.begin(async (tx) => {
        await tx`insert into accounting_transitions (year, kind, balances, corrections) values (2026, 'direkt', '[]', '[]')`;
        await tx`update company set bilanz_ab_jahr = 2026, bilanz_einstieg = 'direkt'`;
      });
      await rechnung(await kunde(stammdaten), 100_000, "2026-10-05", null);
      const { einzelBilanzgewinn } = await import("../jahreserklaerung/index.ts");
      expect((await einzelBilanzgewinn(2026)).gewinn).toBe(100_000);
      expect(await bericht(HEUTE)).toMatchObject({ gewinn: 100_000, ergebnis: { anteil: 30_000 } });
    }, 30_000);

    it("nach einem befreiten Jahr wieder monatlich: Es läuft der Januar 2027, nicht der des befreiten Jahres", async () => {
      await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, 'keine'), (2027, 1, 'monatlich')`;
      expect((await bericht("2027-01-20"))!.umsatzsteuer).toMatchObject({ befreit: false, laufendAb: { year: 2027, month: 1 } });
    });

    it("ab Juli wieder vierteljährlich: Im August läuft das 3. Quartal, bis Juni kommt die Umsatzsteuer mit der Jahreserklärung", async () => {
      await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, 'keine'), (2026, 7, 'vierteljaehrlich')`;
      expect((await bericht("2026-08-15"))!.umsatzsteuer).toMatchObject({
        befreit: false,
        befreitBis: { year: 2026, month: 6 },
        laufendAb: { year: 2026, month: 7 },
      });
    });

    // Buchungen im Oktober: 380 €. Ohne Entwurf nach der Abgabe verrechnet Haben beides im selben Zeitraum
    it.each([
      ["noch offen: zählt nicht als Schuld", 0, 38_000],
      ["zum Teil eingegangen: zählt mit diesem Teil", 20_000, 58_000],
      ["ganz eingegangen: ist zurückzuzahlen", 50_000, 88_000],
    ])("Berichtigung einer Erstattung über 500 € im Entwurf, %s", async (_, eingegangen, offen) => {
      await sql`update company set versteuerung = 'soll'`;
      await rechnung(await kunde(stammdaten), 200_000, "2026-10-05", null);
      const [abgabe] = await sql<{ id: string }[]>`insert into vat_returns (year, month, kz83, status, source, sent_at, locked_at)
        values (2026, 10, -50000, 'sent', 'manuell', now(), now()) returning id`;
      if (eingegangen > 0) {
        const transactionId = await umsatz("2026-11-10", "Finanzamt Regensburg", eingegangen);
        await bank.allocate(ACTOR, { kind: "ustva", transactionId, amount: eingegangen, vatReturnId: abgabe!.id });
      }
      await umsatzsteuer.createCorrection(ACTOR, { year: 2026, month: 10 });
      expect((await bericht(HEUTE))!.umsatzsteuer.betrag).toBe(offen);
    });

    it("Zeitraum vor der ersten Voranmeldung aus Haben steckt nicht im Betrag", async () => {
      await sql`update company set versteuerung = 'soll', erste_voranmeldung = '2026-11'`;
      await rechnung(await kunde(stammdaten), 200_000, "2026-10-05", null);
      expect((await bericht(HEUTE))!.umsatzsteuer).toMatchObject({ betrag: 0, bis: null });
    });

    it("Zahlung ohne Bezug mindert den Oktober ab dem 1. November, nicht am letzten Tag des Zeitraums", async () => {
      await sql`update company set versteuerung = 'soll'`;
      await rechnung(await kunde(stammdaten), 200_000, "2026-10-05", null);
      const zahlen = async (datum: string, cent: number) =>
        bank.allocate(ACTOR, { kind: "ustVorauszahlung", transactionId: await umsatz(datum, "Finanzamt Regensburg", -cent), amount: -cent });
      await zahlen("2026-10-31", 7_000);
      expect((await bericht(HEUTE))!.umsatzsteuer.betrag).toBe(38_000);
      await zahlen("2026-11-01", 5_000);
      expect((await bericht(HEUTE))!.umsatzsteuer.betrag).toBe(33_000);
    });

    it("Zahlung ohne Bezug: erst der August, dann der September, der Oktober erst nach seinem Ende", async () => {
      await sql`update company set versteuerung = 'soll'`;
      const contactId = await kunde(stammdaten);
      for (const [datum, netto] of [
        ["2026-08-03", 100_000],
        ["2026-09-07", 500_000],
        ["2026-10-05", 200_000],
      ] as const)
        await rechnung(contactId, netto, datum, null);
      const stand = async () => (await bericht(HEUTE))!.umsatzsteuer;
      expect(await stand()).toMatchObject({ betrag: 19_000 + 95_000 + 38_000, ohneVoranmeldung: [8, 9, 10].map((month) => ({ year: 2026, month })) });
      const zahlen = async (datum: string, cent: number) =>
        bank.allocate(ACTOR, { kind: "ustVorauszahlung", transactionId: await umsatz(datum, "Finanzamt Regensburg", -cent), amount: -cent });
      // Im September war nur der August abgelaufen: Die 10 € zu viel mindern nichts
      await zahlen("2026-09-10", 20_000);
      expect((await stand()).betrag).toBe(95_000 + 38_000);
      await zahlen("2026-11-10", 100_000);
      expect((await stand()).betrag).toBe(33_000);
    }, 30_000);

    /** Soll-Versteuerung mit abgegebenem und bezahltem September; offen sind August (190 €) und Oktober (380 €) */
    async function septemberBezahlt() {
      await sql`update company set versteuerung = 'soll'`;
      const contactId = await kunde(stammdaten);
      for (const [datum, netto] of [
        ["2026-08-03", 100_000],
        ["2026-09-07", 500_000],
        ["2026-10-05", 200_000],
      ] as const)
        await rechnung(contactId, netto, datum, null);
      const [abgabe] = await sql<{ id: string }[]>`insert into vat_returns (year, month, kz83, status, source, sent_at, locked_at)
        values (2026, 9, 95000, 'sent', 'manuell', now(), now()) returning id`;
      const transactionId = await umsatz("2026-10-12", "Finanzamt Regensburg", -95_000);
      await bank.allocate(ACTOR, { kind: "ustva", transactionId, amount: -95_000, vatReturnId: abgabe!.id });
    }

    it.each(["2026-10-20", "2026-10-31", "2026-11-01"])(
      "dazwischen abgegeben: Die Zahlung ohne Bezug vom %s tilgt den August",
      async (datum) => {
        await septemberBezahlt();
        expect((await bericht(HEUTE))!.umsatzsteuer).toMatchObject({
          betrag: 19_000 + 38_000,
          ohneVoranmeldung: [8, 10].map((month) => ({ year: 2026, month })),
        });
        const transactionId = await umsatz(datum, "Finanzamt Regensburg", -25_000);
        await bank.allocate(ACTOR, { kind: "ustVorauszahlung", transactionId, amount: -25_000 });
        // Was über den August hinausgeht, zählt für den Oktober erst, wenn er abgelaufen ist
        expect((await bericht(HEUTE))!.umsatzsteuer.betrag).toBe(datum < "2026-11-01" ? 38_000 : 32_000);
      },
      30_000,
    );

    it("Erstattung und Zahlung ohne Bezug im selben Monat: Die Zahlung zählt, eine zurückgegebene Lastschrift nicht", async () => {
      // März: 10.000 € Einkauf mit 1.900 € Vorsteuer, April: 4.000 € Umsatz mit 760 €
      await sql.begin(async (tx) => {
        const [eintrag] = await tx<{ id: string }[]>`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
          values ('2026-03-10', 'Einkauf', 'manuell', gen_random_uuid(), 'SKR03') returning id`;
        await tx`insert into journal_lines (entry_id, account, debit, credit, tax_code) values (${eintrag!.id}, '4980', 1000000, 0, '9'),
          (${eintrag!.id}, '1576', 190000, 0, null), (${eintrag!.id}, '1200', 0, 1190000, null)`;
        await tx`update journal_entries set locked_at = now() where id = ${eintrag!.id}`;
      });
      await rechnung(await kunde(stammdaten), 400_000, "2026-04-07", "2026-04-20");
      const ohneBezug = async (datum: string, cent: number) =>
        bank.allocate(ACTOR, { kind: "ustVorauszahlung", transactionId: await umsatz(datum, "Finanzamt Regensburg", cent), amount: cent });
      const offen = async () => [(await bericht("2026-05-20"))!.umsatzsteuer.betrag, (await bericht("2026-06-20"))!.umsatzsteuer.betrag];
      expect(await offen()).toEqual([76_000, 76_000]);
      await ohneBezug("2026-05-11", -76_000);
      await ohneBezug("2026-05-13", 190_000);
      expect(await offen()).toEqual([0, 0]);
      await ohneBezug("2026-05-15", 76_000);
      expect(await offen()).toEqual([76_000, 76_000]);
    }, 30_000);

    it("eine zurückgegebene Lastschrift macht die Umsatzsteuer wieder offen, mit und ohne Voranmeldung", async () => {
      await septemberBezahlt();
      const ohneBezug = async (datum: string, cent: number) =>
        bank.allocate(ACTOR, { kind: "ustVorauszahlung", transactionId: await umsatz(datum, "Finanzamt Regensburg", cent), amount: cent });
      const offen = async () => (await bericht(HEUTE))!.umsatzsteuer.betrag;
      // Die Zahlung für den September hat einen Bezug auf seine Voranmeldung
      await ohneBezug("2026-11-02", 95_000);
      expect(await offen()).toBe(19_000 + 95_000 + 38_000);
      expect((await umsatzsteuer.ladeZahllast(HEUTE)).posten).toMatchObject([{ month: 9, offen: 95_000 }]);
      await ohneBezug("2026-11-03", -95_000);
      expect(await offen()).toBe(19_000 + 38_000);
      // Für den August vor dem Ende des Oktobers gezahlt, danach zurückgegeben
      await ohneBezug("2026-10-30", -19_000);
      expect(await offen()).toBe(38_000);
      await ohneBezug("2026-11-03", 19_000);
      expect(await offen()).toBe(19_000 + 38_000);
    }, 30_000);

    it("Fälligkeit früherer Zeiträume: mit der Dauerfristverlängerung ihres eigenen Jahres", async () => {
      await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, 'monatlich')`;
      await sql`insert into vat_extensions (year, active, sondervorauszahlung) values (2026, true, null), (2027, false, null)`;
      await rechnung(await kunde(stammdaten), 500_000, "2026-11-02", null);
      const { fruehere } = await umsatzsteuer.ladeZahllast("2027-02-05");
      expect(fruehere.map((z) => [z.month, z.faellig])).toEqual([
        [11, "2027-01-11"],
        [12, "2027-02-10"],
      ]);
    }, 30_000);

    describe("Sondervorauszahlung", () => {
      const anmelden = (jahr: number, betrag: number | null) =>
        sql`insert into vat_extensions (year, active, sondervorauszahlung) values (${jahr}, true, ${betrag})`;
      const zeilen = async (heute: string) => (await bericht(heute))!.sondervorauszahlungen;

      it("angemeldet zählt sie, bis sie gezahlt ist", async () => {
        await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, 'monatlich')`;
        // Der erste Bankumsatz liegt vor dem Termin, sonst gälte sie als schon früher gezahlt
        await umsatz("2026-01-12", "Nordwerk", 1_000);
        await anmelden(2026, 90_000);
        expect(await zeilen("2026-02-05")).toEqual([{ jahr: 2026, betrag: 90_000 }]);
        expect((await bericht("2026-02-05"))!.ergebnis!.bedarf).toBe(90_000);
        const transactionId = await umsatz("2026-02-10", "Finanzamt Regensburg", -90_000);
        await bank.allocate(ACTOR, { kind: "sondervorauszahlung", transactionId, amount: -90_000 });
        expect(await zeilen("2026-02-12")).toEqual([]);
      }, 30_000);

      it("nur geschätzt oder vierteljährlich zählt sie nicht", async () => {
        await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, 'monatlich'), (2027, 1, 'vierteljaehrlich')`;
        await umsatz("2026-01-12", "Nordwerk", 1_000);
        await anmelden(2026, null);
        await anmelden(2027, 90_000);
        expect(await zeilen(HEUTE)).toEqual([]);
        await sql`update vat_frequencies set frequency = 'monatlich' where year = 2027`;
        expect(await zeilen(HEUTE)).toEqual([{ jahr: 2027, betrag: 90_000 }]);
      }, 30_000);

      it("als Kleinunternehmer zählt sie nicht", async () => {
        // Der Wechsel gilt ab dem Tag des Speicherns
        const morgen = addDays(today(), 1);
        const jahr = kalenderjahr(morgen);
        await umsatz("2026-01-12", "Nordwerk", 1_000);
        await anmelden(jahr, 90_000);
        expect(await zeilen(morgen)).toEqual([{ jahr, betrag: 90_000 }]);
        await sql`update company set kleinunternehmer = true`;
        expect(await zeilen(morgen)).toEqual([]);
      }, 30_000);
    });

    it("ein Konto ohne bekannten Stand: Die übrigen zählen weiter", async () => {
      await konto("Steuern", "steuer", null);
      await konto("Tagesgeld", "ruecklage", 100_000);
      expect(await bericht(HEUTE)).toMatchObject({
        konten: [
          { name: "Steuern", stand: null },
          { name: "Tagesgeld", stand: 100_000 },
        ],
        vorhanden: 100_000,
      });
    });

    it("freiberuflich: kein Hinweis auf Gewerbesteuer", async () => {
      expect((await bericht(HEUTE))!.gewerbe).toBe(true);
      await sql`update company set einkunftsart = 'selbstaendig'`;
      expect((await bericht(HEUTE))!.gewerbe).toBe(false);
    });

    it.each(["gbr", "gmbh"] as const)("%s: keine Rücklage", async (rechtsform) => {
      await firma(sql, { rechtsform, kontenrahmen: "SKR04", versteuerung: "soll" });
      expect(await bericht(HEUTE)).toBeNull();
    });
  });

  it("rechnet die Umsatzsteuer wie die Übersicht", async () => {
    await firma(sql, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const contactId = await kunde(stammdaten);
    await rechnung(contactId, 500_000, "2026-09-07", null);
    await rechnung(contactId, 200_000, "2026-10-05", null);
    const { offeneZahllast } = await import("@haben/core");
    const uebersicht = await umsatzsteuer.ladeZahllast(HEUTE);
    const { offen } = offeneZahllast({
      posten: uebersicht.posten,
      zeitraum: uebersicht.period,
      status: uebersicht.current?.status ?? null,
      voranmeldungenAb: uebersicht.voranmeldungenAb,
      berechnet: uebersicht.computedKz83,
      angemeldet: uebersicht.angemeldet,
      gezahlt: uebersicht.vatPaid,
      fruehere: uebersicht.fruehere,
    });
    expect(uebersicht.fruehere).toEqual([{ year: 2026, month: 9, faellig: "2026-10-12", berechnet: 95_000, gezahlt: 0 }]);
    expect(offen).toBe(133_000);
    expect((await bericht(HEUTE))!.umsatzsteuer.betrag).toBe(offen);
  }, 30_000);
});
