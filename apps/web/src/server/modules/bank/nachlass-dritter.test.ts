import { afterEach, describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import {
  actor,
  ausgabe,
  belegangaben,
  bucheBeleg,
  euerStimmt,
  firma,
  keineAbweichung,
  summeAusgaben,
  umgebung,
  umsatz,
} from "../auswertungen/test-aufladung.ts";
import { type KontierteEingabe, mitKontierung } from "../belege/test-kontierung.ts";

/*
 * Rest eines Belegs als Nachlass eines Dritten (#1895): Ein Gutschein des Marktplatzes trägt einen Teil des Kaufpreises. Der
 * Beleg ist danach ausgeglichen, seine Vorsteuer bleibt (UStAE 17.2 Abs. 7), sein Aufwand sinkt um den Nachlass (§ 255 Abs. 1
 * Satz 3 HGB). In der EÜR zählt, was abgeflossen ist (§ 11 Abs. 2 Satz 1 EStG). Beispiel aus dem Issue, Daten erfunden:
 * 319,00 € mit 50,93 € Vorsteuer, gezahlt 294,00 €, Gutschein 25,00 €.
 */
describe.skipIf(!testDatabaseUrl)("Rest als Nachlass eines Dritten (Postgres)", { timeout: 60_000 }, () => {
  const u = umgebung();
  afterEach(() => vi.useRealTimers());
  const beleg = (tag: string, mehr: Partial<KontierteEingabe> = {}, netto = 268_07, steuer = 50_93) =>
    bucheBeleg(u, mitKontierung({ ...belegangaben(tag, netto, steuer), category: "software", ...mehr }));
  const zahle = async (documentId: string, tag: string, betrag: number, rest: "nachlassDritter" | "skontoErhalten" = "nachlassDritter") => {
    const transactionId = await umsatz(u, tag, -betrag, "Kauf im Marktplatz");
    await u.bank.allocateWithRest(actor, { transactionId, target: { kind: "document", documentId }, rest });
    return transactionId;
  };
  const kz66 = async (year: number, month: number) => (await u.figures.computeVatFigures({ year, month })).kz66;
  const euer = async (year: number) => {
    const e = await u.reports.euerForYear(year);
    return { software: ausgabe(e, "ausgabe:software"), vorsteuer: ausgabe(e, "vorsteuer"), summe: summeAusgaben(e) };
  };
  /** Einnahmen minus Ausgaben der EÜR: Eine Kursdifferenz kann auf beiden Seiten stehen */
  const euerSaldo = async (year: number) => {
    const e = await u.reports.euerForYear(year);
    return e.einnahmen.reduce((s, l) => s + l.amount, 0) - summeAusgaben(e);
  };
  /** Storniert einen Beleg von 2025 samt Zuordnung am 10.03.2026; die Voranmeldung für Dezember 2025 ist schon gesendet */
  const storniereImFolgejahr = async (documentId: string, transactionId: string) => {
    await u.sql`insert into vat_returns (year, month, status) values (2025, 12, 'sent')`;
    const [zuordnung] = await u.sql<{ id: string }[]>`select id from allocations where transaction_id = ${transactionId}`;
    const { cancelDocument } = await import("../belege/cancellation.ts");
    await cancelDocument(actor, documentId, { allocationIds: [zuordnung!.id], reason: "falsch erfasst" }, "2026-03-10");
  };
  /** Zeilen der Ausbuchungen, wie sie im Journal stehen: Konto, Soll − Haben, Steuerschlüssel, Kostenstellen */
  const buchung = async () =>
    (
      await u.sql<{ zeile: string }[]>`
        select concat_ws('|', l.account, l.debit - l.credit, coalesce(l.tax_code, '-'), l.kost1, l.kost2) as zeile
          from journal_lines l join journal_entries e on e.id = l.entry_id where e.source_type = 'ausbuchung' order by e.created_at, l.account, l.kost1`
    ).map((z) => z.zeile);
  const offen = async (id: string) => {
    const [zeile] = await u.sql<{ offen: number }[]>`
      select (d.gross + coalesce((select sum(amount) from allocations where document_id = d.id), 0)
                      + coalesce((select sum(amount) from write_offs where document_id = d.id), 0))::int as offen from documents d where d.id = ${id}`;
    return zeile!.offen;
  };

  it.each([
    ["SKR03", "ist", "1600", "4964"],
    ["SKR04", "soll", "3300", "6837"],
  ] as const)("%s, %s: Beleg ausgeglichen, Vorsteuer unverändert, Aufwand um den Gutschein kleiner", async (kr, versteuerung, verbindlichkeiten, aufwand) => {
    await firma(u, kr, versteuerung);
    const id = await beleg("2026-10-05");
    await zahle(id, "2026-10-06", 294_00);

    expect(await buchung()).toEqual([`${verbindlichkeiten}|2500|-`, `${aufwand}|-2500|-`]);
    expect(await u.bank.listWriteOffs({ documentId: id })).toMatchObject([{ kind: "nachlassDritter", amount: -25_00, date: "2026-10-06" }]);
    expect(await offen(id)).toBe(0);
    expect(await kz66(2026, 10)).toBe(50_93);
    expect(await euer(2026)).toEqual({ software: 243_07, vorsteuer: 50_93, summe: 294_00 });
    await keineAbweichung(u, 2026, 10);
  });

  it("Kleinunternehmer: Aufwand ist, was gezahlt wurde", async () => {
    await firma(u, "SKR03", "ist", true);
    await zahle(await beleg("2026-10-05"), "2026-10-06", 294_00);
    expect(await euer(2026)).toEqual({ software: 294_00, vorsteuer: 0, summe: 294_00 });
    await keineAbweichung(u, 2026, 10);
  });

  it("mehrere Positionen: anteilig nach dem Aufwand, mit Konto und KOST1 der Position", async () => {
    await firma(u);
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const [a, b] = [
      await createCostCenter(actor, { dimension: "kost1", code: "LADEN", name: "Laden" }),
      await createCostCenter(actor, { dimension: "kost1", code: "WERK", name: "Werkstatt" }),
    ];
    const positions = [
      { category: "software" as const, taxRate: 1900 as const, net: 60_00, kost1Id: a },
      { category: "buero" as const, taxRate: 1900 as const, net: 40_00, kost1Id: b },
    ];
    await zahle(await beleg("2026-10-05", { positions: positions as KontierteEingabe["positions"] }, 100_00, 19_00), "2026-10-06", 109_00);
    expect(await buchung()).toEqual(["1600|1000|-", "4930|-400|-|WERK", "4964|-600|-|LADEN"]);
    const jahr = await u.reports.euerForYear(2026);
    expect([ausgabe(jahr, "ausgabe:software"), ausgabe(jahr, "ausgabe:buero"), ausgabe(jahr, "vorsteuer")]).toEqual([54_00, 36_00, 19_00]);
    // Je Kostenstelle der Aufwand abzüglich ihres Anteils; nach der EÜR zusammen mit ihrer Vorsteuer (11,40 € und 7,60 €)
    const { kostenstellenBericht } = await import("../auswertungen/kostenstellen-bericht.ts");
    const jeStelle = async (modus: "buchung" | "euer") => {
      const { gruppen } = await kostenstellenBericht({ von: "2026-01-01", bis: "2026-12-31", seite: 1, modus });
      return Object.fromEntries(gruppen.map((g) => [g.kost1, g.betrag]));
    };
    expect([await jeStelle("buchung"), await jeStelle("euer")]).toMatchObject([
      { LADEN: 54_00, WERK: 36_00 },
      { LADEN: 65_40, WERK: 43_60 },
    ]);
    await keineAbweichung(u, 2026, 10);
  });

  it("KOST2 der Position steht auch am Nachlass", async () => {
    await firma(u);
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const [kost1Id, kost2Id] = [
      await createCostCenter(actor, { dimension: "kost1", code: "LAGER", name: "Lager" }),
      await createCostCenter(actor, { dimension: "kost2", code: "UMBAU", name: "Umbau" }),
    ];
    const positions = [{ category: "software" as const, taxRate: 1900 as const, net: 100_00, kost1Id, kost2Id }] as KontierteEingabe["positions"];
    await zahle(await beleg("2026-10-05", { positions }, 100_00, 19_00), "2026-10-06", 109_00);
    expect(await buchung()).toEqual(["1600|1000|-", "4964|-1000|-|LAGER|UMBAU"]);
  });

  it("nach einer Teilzahlung: nur der Rest der letzten Zahlung ist der Nachlass", async () => {
    await firma(u);
    const id = await beleg("2026-10-05");
    await u.bank.allocate(actor, { kind: "document", transactionId: await umsatz(u, "2026-10-06", -100_00, "Anzahlung"), documentId: id, amount: -100_00 });
    await zahle(id, "2026-11-06", 194_00);
    expect(await offen(id)).toBe(0);
    expect((await euer(2026)).summe).toBe(294_00);
    await keineAbweichung(u, 2026, 11);
  });

  it("Bewirtung: der Nachlass mindert abziehbaren und nicht abziehbaren Teil, die Vorsteuer bleibt", async () => {
    await firma(u);
    await zahle(await beleg("2026-10-05", { category: "bewirtung" }, 100_00, 19_00), "2026-10-06", 109_00);
    const jahr = await u.reports.euerForYear(2026);
    expect([ausgabe(jahr, "ausgabe:bewirtung"), jahr.bewirtungNichtAbziehbar, ausgabe(jahr, "vorsteuer")]).toEqual([63_00, 27_00, 19_00]);
    await keineAbweichung(u, 2026, 10);
  });

  it("Hardware bis 800 € netto geht wie beim Skonto", async () => {
    await firma(u);
    await zahle(await beleg("2026-10-05", { category: "hardware" }), "2026-10-06", 294_00);
    expect(ausgabe(await u.reports.euerForYear(2026), "ausgabe:hardware")).toBe(243_07);
    await keineAbweichung(u, 2026, 10);
  });

  it("neben einem Skonto mindert nur das Skonto die Vorsteuer", async () => {
    await firma(u);
    const id = await beleg("2026-10-05", {}, 100_00, 19_00);
    await u.bank.writeOff(actor, { kind: "nachlassDritter", documentId: id, date: "2026-10-06", amount: -11_90 });
    expect(await kz66(2026, 10)).toBe(19_00);
    await zahle(id, "2026-10-07", 95_20, "skontoErhalten");
    expect([await offen(id), await kz66(2026, 10)]).toEqual([0, 17_10]);
    await keineAbweichung(u, 2026, 10);
  });

  it("vor der Leistung gezahlt: Vorsteuer aus dem Nachlass erst mit der Leistung, zusammen die des Belegs", async () => {
    await firma(u);
    await zahle(await beleg("2026-02-10", { serviceFrom: "2026-03-01", serviceTo: "2026-03-31" }), "2026-02-20", 294_00);
    const [februar, maerz] = [await kz66(2026, 2), await kz66(2026, 3)];
    expect([februar, februar + maerz]).toEqual([46_94, 50_93]);
    expect((await euer(2026)).summe).toBe(294_00);
    await keineAbweichung(u, 2026, 2);
    await keineAbweichung(u, 2026, 3);
  });

  it("Jahr der Leistung abgeschlossen: Zahlung und Nachlass geben zusammen die ganze Vorsteuer frei", async () => {
    await firma(u);
    // Beim Buchen steht die Leistung noch aus; später wäre die Vorsteuer schon mit dem Beleg freigegeben
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2025-12-10T10:00:00Z") });
    const id = await beleg("2025-12-10", { serviceFrom: "2026-01-01", serviceTo: "2026-01-31" });
    await u.sql`insert into year_closings (year) values (2026)`;
    vi.setSystemTime(new Date("2027-01-10T10:00:00Z"));
    await zahle(id, "2027-01-10", 294_00);
    const [konto] = await u.sql<{ saldo: number }[]>`select sum(debit - credit)::int as saldo from journal_lines where account = '1548'`;
    expect([await kz66(2027, 1), konto!.saldo]).toEqual([50_93, 0]);
  });

  it("Teilabzug: EÜR und Voranmeldung nennen dieselbe Vorsteuer", async () => {
    await firma(u);
    await zahle(await beleg("2026-10-05", { vorsteuerAnteil: 3_333 }), "2026-10-06", 294_00);
    expect([ausgabe(await u.reports.euerForYear(2026), "vorsteuer"), await kz66(2026, 10)]).toEqual([16_97, 16_97]);
    await keineAbweichung(u, 2026, 10);
  });

  it("höchstens der Aufwand des Belegs, auch zusammen mit einem früheren Nachlass", async () => {
    await firma(u);
    const id = await beleg("2026-10-05");
    const nachlass = (amount: number) => u.bank.writeOff(actor, { kind: "nachlassDritter", documentId: id, date: "2026-10-06", amount });
    await expect(nachlass(-268_08)).rejects.toThrow(/noch 268,07/);
    await nachlass(-200_00);
    await expect(nachlass(-68_08)).rejects.toThrow(/noch 68,07/);
    await nachlass(-68_07);
    expect(await offen(id)).toBe(50_93);
    expect(await buchung()).toEqual(["1600|20000|-", "4964|-20000|-", "1600|6807|-", "4964|-6807|-"]);
  });

  it("Obergrenze: ein aufgehobener Nachlass zählt nicht mit, und Beträge über 21,4 Mio. € gehen", async () => {
    await firma(u);
    const id = await beleg("2026-10-05", {}, 50_000_000_00, 9_500_000_00);
    const nachlass = (amount: number) => u.bank.writeOff(actor, { kind: "nachlassDritter", documentId: id, date: "2026-10-06", amount });
    await nachlass(-30_000_000_00);
    const [erster] = await u.bank.listWriteOffs({ documentId: id });
    await u.bank.reverseWriteOff(actor, erster!.id, "2026-10-07");
    await nachlass(-30_000_000_00);
    await expect(nachlass(-20_000_000_01)).rejects.toThrow(/noch 20\.000\.000,00/);
  });

  it("gleichzeitige Nachlässe überschreiten den Aufwand nicht", async () => {
    await firma(u);
    const id = await beleg("2026-10-05");
    const nachlass = () => u.bank.writeOff(actor, { kind: "nachlassDritter", documentId: id, date: "2026-10-06", amount: -150_00 });
    const ergebnisse = await Promise.allSettled([nachlass(), nachlass(), nachlass(), nachlass()]);
    expect(ergebnisse.filter((e) => e.status === "fulfilled")).toHaveLength(1);
  });

  it("Kursdifferenz, Beleg im Folgejahr storniert: auch sie bleibt in keinem Jahr stehen", async () => {
    await firma(u);
    // 100,00 USD + 19,00 USD zu 1,0812: 110,06 €
    const amounts = [{ taxRate: 1900, net: 0, tax: 0, originalNet: 100_00, originalTax: 19_00 }] as KontierteEingabe["amounts"];
    const id = await beleg("2025-12-15", { currency: "USD", exchangeRate: "1,0812", amounts });
    const transactionId = await umsatz(u, "2025-12-16", -109_00, "Kauf in USD");
    await u.bank.allocateWithRest(actor, { transactionId, target: { kind: "document", documentId: id }, rest: "kursdifferenz" });
    await storniereImFolgejahr(id, transactionId);
    expect([await euerSaldo(2025), await euerSaldo(2026)]).toEqual([0, 0]);
  });

  it("Beleg im Folgejahr storniert: in beiden Jahren bleibt keine Ausgabe, neu erfasst zählt nur die Zahlung", async () => {
    await firma(u);
    const id = await beleg("2025-12-15");
    const transactionId = await zahle(id, "2025-12-16", 294_00);
    await storniereImFolgejahr(id, transactionId);
    expect([(await euer(2025)).summe, (await euer(2026)).summe]).toEqual([0, 0]);
    const neu = await beleg("2025-12-15");
    await u.bank.allocateWithRest(actor, { transactionId, target: { kind: "document", documentId: neu }, rest: "nachlassDritter" });
    expect((await euer(2025)).summe + (await euer(2026)).summe).toBe(294_00);
  });

  it.each([
    ["im selben Jahr", "2026-10-05", "2026-10-06"],
    ["aus dem Vorjahr", "2025-12-15", "2025-12-16"],
  ])("Zuordnung %s aufgehoben: der Beleg ist wieder offen, und zusammen bleibt keine Ausgabe", async (_, tag, zahltag) => {
    await firma(u);
    const id = await beleg(tag);
    const transactionId = await zahle(id, zahltag, 294_00);
    const [zuordnung] = await u.sql<{ id: string }[]>`select id from allocations where transaction_id = ${transactionId}`;
    await u.bank.reverseAllocation(actor, zuordnung!.id);
    expect(await offen(id)).toBe(319_00);
    expect(await u.bank.listWriteOffs({ documentId: id })).toMatchObject([{ kind: "nachlassDritter", reversed: true }]);
    expect((await euer(2025)).summe + (await euer(2026)).summe).toBe(0);
    await euerStimmt(u, 2025);
    await euerStimmt(u, 2026);
  });

  it("nach einem Wechsel des Kontenrahmens auf das Konto gleicher Bedeutung", async () => {
    await firma(u, "SKR03");
    const id = await beleg("2025-12-15");
    await u.sql`update company set kontenrahmen = 'SKR04'`;
    await zahle(id, "2026-01-05", 294_00);
    expect(await buchung()).toEqual(["3300|2500|-", "6837|-2500|-"]);
    expect(await euer(2026)).toEqual({ software: 243_07, vorsteuer: 50_93, summe: 294_00 });
  });

  it.each<[string, Partial<KontierteEingabe>, RegExp]>([
    ["§ 13b", { reverseCharge: "eu", supplierUstId: "ATU12345678", amounts: [{ taxRate: 1900, net: 268_07, tax: 0 }] }, /Nachlass.*§ 13b/],
    ["Privatanteil", { privateShare: 40 }, /Nachlass.*Privatanteil/],
    ["Einfuhrumsatzsteuer", { category: "einfuhrumsatzsteuer", amounts: [{ taxRate: 0, net: 100_00, tax: 0 }] }, /kein Aufwand/],
  ])("abgelehnt bei %s, ohne etwas zu buchen", async (_, mehr, meldung) => {
    await firma(u);
    const id = await beleg("2026-10-05", mehr);
    await expect(zahle(id, "2026-10-06", 80_00)).rejects.toThrow(meldung);
    expect([await buchung(), (await u.sql`select id from allocations`).length]).toEqual([[], 0]);
  });

  it("abgelehnt bei einem übernommenen Beleg, dessen Aufwand im Saldenvortrag steht", async () => {
    await firma(u);
    const { id } = await u.documents.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 18, 95]), filename: "uebernommen.jpg" });
    await u.documents.updateDocument(actor, id, mitKontierung({ ...belegangaben("2025-12-15", 268_07, 50_93), category: "software" }));
    await u.sql`update documents set status = 'gebucht' where id = ${id}`;
    const { openBooks, post } = await import("../buchhaltung/index.ts");
    const { withActor } = await import("../../db/actor.ts");
    const zeile = (account: string, debit: number, credit: number) => ({ account, debit, credit, taxCode: null });
    await withActor(actor, async (tx) => {
      const lines = [zeile("9000", 319_00, 0), zeile("1600", 0, 319_00)];
      await post(tx, await openBooks(tx), { date: "2026-01-01", description: "Übernahme", sourceType: "document", sourceId: id, lines });
    });
    await expect(zahle(id, "2026-01-05", 294_00)).rejects.toThrow(/übernommen/);
    expect(await buchung()).toEqual([]);
  });

  it("abgelehnt bei einer Gutschrift, über dem offenen Betrag und auf eine Rechnung", async () => {
    await firma(u);
    const gutschrift = await beleg("2026-10-05", {}, -100_00, -19_00);
    await expect(u.bank.writeOff(actor, { kind: "nachlassDritter", documentId: gutschrift, date: "2026-10-06" })).rejects.toThrow(/Gutschrift/);
    const id = await beleg("2026-10-05");
    await expect(u.bank.writeOff(actor, { kind: "nachlassDritter", documentId: id, date: "2026-10-06", amount: -320_00 })).rejects.toThrow(/nur noch über/);
    const transactionId = await umsatz(u, "2026-10-06", 10_00, "Eingang");
    const rechnung = { kind: "invoice" as const, invoiceId: crypto.randomUUID() };
    await expect(u.bank.allocateWithRest(actor, { transactionId, target: rechnung, rest: "nachlassDritter" })).rejects.toThrow(/gelten für Belege/);
  });
});
