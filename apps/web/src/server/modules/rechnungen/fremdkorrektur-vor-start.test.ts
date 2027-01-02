import { ACCOUNTS } from "@haben/core";
import { buildEInvoice } from "@haben/dokumente";
import { describe, expect, it } from "vitest";
import { sampleDocument } from "../../../../../../packages/dokumente/src/samples.ts";
import { testDatabaseUrl } from "../../test-db.ts";
import {
  korrekturVorStartUmgebung,
  m,
  year,
  start,
  rechnungsdatum,
  korrekturdatum,
  actor,
  startInHaben,
  webdesign,
  firma,
  datei,
  uebernehmen,
  zurueckzahlen,
  salden,
  monat,
  integrity,
} from "../archiv/test-korrektur-vor-start.ts";

describe.skipIf(!testDatabaseUrl)("Korrektur zu einer Rechnung vor dem Start übernehmen (Postgres, #2911)", () => {
  korrekturVorStartUmgebung();

  it("UG: Korrektur ohne übernommene Rechnung bucht die Minderung auch bei Leistungszeitraum (#3728)", async () => {
    const contactId = await firma({ kontenrahmen: "SKR04", versteuerung: "soll", eroeffnung: false });
    await m.sql`update company set rechtsform = 'ug'`;
    const a = ACCOUNTS.SKR04;
    await m.korrektur.adoptKorrekturVorStartFile(
      actor,
      { contactId, number: "SHOP-S-1042", issueDate: korrekturdatum, bezahlt: true },
      await datei(),
      async () => start,
    );
    expect(await salden("SKR04")).toEqual({
      [a.forderungen]: -29_90,
      [a.erloese[1900]]: 25_13,
      [a.ustNichtFaellig[1900]]: 4_77,
    });
  });

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "%s, %s: bucht die Minderung, die Steuer mindert erst die Rückzahlung",
    async (kontenrahmen, versteuerung) => {
      const a = ACCOUNTS[kontenrahmen];
      const kunde = await firma({ kontenrahmen, versteuerung });
      const { id } = await uebernehmen(kunde, await datei());
      const { paymentsReportVat } = await import("./invoice-tax.ts");
      expect(await paymentsReportVat({ id, issueDate: korrekturdatum, correctsId: null })).toBe(true);
      expect(await m.sql`select source from file_texts where invoice_id = ${id}`).toEqual([{ source: "pdf-textebene" }]);
      expect(
        await m.sql`select kind, status, corrects_id, external_source, reduction_rule, tax_treatment, net, tax, gross, service_date::text
      from invoices where id = ${id}`,
      ).toEqual([
        {
          kind: "korrektur",
          status: "final",
          corrects_id: null,
          external_source: "fremdsystem",
          reduction_rule: "rueckgewaehr",
          tax_treatment: "regulaer",
          net: -25_13,
          tax: -4_77,
          gross: -29_90,
          service_date: rechnungsdatum,
        },
      ]);
      // Die Forderung aus den alten Büchern ist bezahlt: Haben schuldet den Betrag, die Steuer wartet auf die Rückzahlung
      expect(await salden(kontenrahmen)).toEqual({
        [a.forderungen]: -29_90,
        [a.erloese[1900]]: 25_13,
        [a.ustNichtFaellig[1900]]: 4_77,
      });
      expect(await monat()).toMatchObject({ kz81: 0, tax81: 0 });

      await zurueckzahlen(id, 29_90);
      expect(await salden(kontenrahmen)).toEqual({ [a.erloese[1900]]: 25_13, [a.ust[1900]]: 4_77 });
      expect(await monat()).toMatchObject({ kz81: -25_13, tax81: -4_77, kz86: 0, kz48: 0 });
      await integrity();
    },
    60_000,
  );

  it("SKR04, Soll: Korrektur im Dezember, Rückzahlung im Januar: EÜR und Voranmeldung im Jahr der Rückzahlung (§ 11 Abs. 2 EStG)", async () => {
    const vorjahr = year - 1;
    const kunde = await firma({ kontenrahmen: "SKR04", versteuerung: "soll", startAm: `${vorjahr}-11-01` });
    const file = await datei({
      issueDate: `${vorjahr}-12-10`,
      leistung: [`${vorjahr}-10-01`, `${vorjahr}-10-15`],
      corrects: { number: "SHOP-1042", issueDate: `${vorjahr}-10-15` },
    });
    const { id } = await uebernehmen(kunde, file, `${vorjahr}-12-10`);
    await zurueckzahlen(id, 29_90, `${year}-01-05`);
    const zeilen = async (j: number) =>
      Object.fromEntries((await m.reports.euerForYear(j)).einnahmen.filter((z) => z.amount !== 0).map((z) => [z.key, z.amount]));
    expect(await zeilen(vorjahr)).toEqual({});
    expect(await zeilen(year)).toEqual({ einnahmenSteuerpflichtig: -25_13, vereinnahmteUst: -4_77 });
    expect(await monat(vorjahr, 12)).toMatchObject({ kz81: 0, tax81: 0 });
    expect(await monat(year, 1)).toMatchObject({ kz81: -25_13, tax81: -4_77 });
    // Aus dem Review: Die Quellen unter den Kennzahlen folgen dem Journal (Rückzahlung), nicht der Soll-Versteuerung
    const quellen = async (j: number, month: number) =>
      (await m.vat.computeVatFigures({ year: j, month })).revenue.filter((r) => r.invoiceId === id).map((r) => ({ base: r.base, tax: r.tax }));
    expect({ dez: await quellen(vorjahr, 12), jan: await quellen(year, 1) }).toEqual({ dez: [], jan: [{ base: -25_13, tax: -4_77 }] });
    await integrity();
  }, 60_000);

  it("SKR03, Soll: Teilkorrektur über zwei Steuersätze mindert je Satz", async () => {
    const a = ACCOUNTS.SKR03;
    const kunde = await firma({ kontenrahmen: "SKR03", versteuerung: "soll" });
    const { id } = await uebernehmen(
      kunde,
      await datei({ lines: [webdesign, { description: "Fachbuch", quantity: 1000, unit: "Stk.", unitPrice: 10_00, taxRate: 700 }] }),
    );
    await zurueckzahlen(id, 29_90 + 10_70);
    expect(await salden("SKR03")).toEqual({ [a.erloese[1900]]: 25_13, [a.erloese[700]]: 10_00, [a.ust[1900]]: 4_77, [a.ust[700]]: 70 });
    expect(await monat()).toMatchObject({ kz81: -25_13, tax81: -4_77, kz86: -10_00, tax86: -70 });
    await integrity();
  }, 60_000);

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "%s, %s: Rechnung aus der Zeit als Kleinunternehmer bleibt nach § 19, auch nach dem Wechsel",
    async (kontenrahmen, versteuerung) => {
      const a = ACCOUNTS[kontenrahmen];
      const kunde = await firma({ kontenrahmen, versteuerung, kleinunternehmerBis: true });
      const { id } = await uebernehmen(kunde, await datei({ kleinunternehmer: true, lines: [{ ...webdesign, unitPrice: 29_90, taxRate: 0 }] }));
      expect(await m.sql`select tax_treatment, tax from invoices where id = ${id}`).toEqual([{ tax_treatment: "kleinunternehmer", tax: 0 }]);
      await zurueckzahlen(id, 29_90);
      expect(await salden(kontenrahmen)).toEqual({ [a.erloeseSonder.kleinunternehmer]: 29_90 });
      // Die Leistung lag vor dem Wechsel: nichts in der Voranmeldung (Kz 48 nur für Zeiträume mit Voranmeldung, #2851)
      expect(await monat()).toEqual({ kz81: 0, tax81: 0, kz86: 0, tax86: 0, kz48: 0 });
      const euer = await m.reports.euerForYear(year);
      const zeile = (key: string) => euer.einnahmen.find((z) => z.key === key)?.amount ?? 0;
      expect({ ku: zeile("einnahmenKleinunternehmer"), steuerpflichtig: zeile("einnahmenSteuerpflichtig") }).toEqual({ ku: -29_90, steuerpflichtig: 0 });
      await integrity();
    },
    60_000,
  );

  // Aus dem TDD-Review: Die Minderung zählt im Zeitraum der Korrektur, der Tag der Leistung entscheidet nur über § 19
  it("Kleinunternehmer in beiden Jahren: Kz 48 im Monat von Korrektur und Rückzahlung, der Dezember vor dem Start bleibt", async () => {
    const kunde = await firma({ kontenrahmen: "SKR03", versteuerung: "ist", ku: true });
    const vorher = await monat(year - 1, 12);
    const { id } = await uebernehmen(kunde, await datei({ kleinunternehmer: true, lines: [{ ...webdesign, unitPrice: 29_90, taxRate: 0 }] }));
    await zurueckzahlen(id, 29_90);
    expect({ dez: (await monat(year - 1, 12)).kz48, jan: (await monat()).kz48 }).toEqual({ dez: vorher.kz48, jan: -29_90 });
    await integrity();
  }, 60_000);

  // Aus dem Review: Bis zur Rückzahlung hält Kz 48 die Minderung fest (UStAE 17.1 Abs. 2 Satz 3), wie bei Kz 81
  it("Kleinunternehmer, Korrektur im Januar, Rückzahlung im Februar: Kz 48 mindert erst im Februar", async () => {
    const kunde = await firma({ kontenrahmen: "SKR03", versteuerung: "ist", ku: true });
    const { id } = await uebernehmen(kunde, await datei({ kleinunternehmer: true, lines: [{ ...webdesign, unitPrice: 29_90, taxRate: 0 }] }));
    expect((await monat()).kz48).toBe(0);
    await zurueckzahlen(id, 29_90, `${year}-02-10`);
    expect({ jan: (await monat()).kz48, feb: (await monat(year, 2)).kz48 }).toEqual({ jan: 0, feb: -29_90 });
    await integrity();
  }, 60_000);

  it("Wechsel zur Regelbesteuerung: die Übernahme ändert den Dezember vor dem Start nicht", async () => {
    const kunde = await firma({ kontenrahmen: "SKR04", versteuerung: "soll", kleinunternehmerBis: true });
    const vorher = await monat(year - 1, 12);
    const { id } = await uebernehmen(kunde, await datei({ kleinunternehmer: true, lines: [{ ...webdesign, unitPrice: 29_90, taxRate: 0 }] }));
    await zurueckzahlen(id, 29_90);
    expect(await monat(year - 1, 12)).toEqual(vorher);
  }, 60_000);

  // #2938: Die Rechnung aus dem Vorjahr war regelbesteuert, ihre Minderung auch nach dem Wechsel zum Kleinunternehmer
  // (Abschn. 19.7 Abs. 8 UStAE); die Voranmeldung des Monats rechnet sie, auch wenn Haben dafür keine Frist nennt
  it.each([
    ["SKR03", "soll"],
    ["SKR04", "ist"],
  ] as const)(
    "%s, %s: Wechsel zum Kleinunternehmer: die Korrektur einer regelbesteuerten Rechnung aus der Zeit davor mindert die Umsatzsteuer",
    async (kontenrahmen, versteuerung) => {
      const a = ACCOUNTS[kontenrahmen];
      const kunde = await firma({ kontenrahmen, versteuerung, kleinunternehmerAb: true });
      const { id } = await uebernehmen(kunde, await datei());
      expect(await m.sql`select tax_treatment, net, tax from invoices where id = ${id}`).toEqual([{ tax_treatment: "regulaer", net: -25_13, tax: -4_77 }]);
      await zurueckzahlen(id, 29_90);
      expect(await salden(kontenrahmen)).toEqual({ [a.erloese[1900]]: 25_13, [a.ust[1900]]: 4_77 });
      expect(await monat()).toMatchObject({ kz81: -25_13, tax81: -4_77, kz48: 0 });
      await integrity();
    },
    60_000,
  );

  it("§ 19 für eine Rechnung, deren Leistung nicht in der Zeit als Kleinunternehmer lag, lehnt Haben ab", async () => {
    const kunde = await firma({ kontenrahmen: "SKR03", versteuerung: "ist" });
    await expect(uebernehmen(kunde, await datei({ kleinunternehmer: true, lines: [{ ...webdesign, unitPrice: 29_90, taxRate: 0 }] }))).rejects.toThrow(
      /Noch nicht bereit/,
    );
    expect(await m.sql`select count(*)::int as n from invoices`).toEqual([{ n: 0 }]);
  }, 60_000);

  it("lehnt ab: noch nichts gebucht, Rechnung nach dem Start, Nummer schon da, nicht bezahlt", async () => {
    const ohneStart = await firma({ kontenrahmen: "SKR03", versteuerung: "ist", eroeffnung: false });
    await expect(uebernehmen(ohneStart, await datei())).rejects.toThrow(/noch nichts gebucht/);

    const kunde = await firma({ kontenrahmen: "SKR03", versteuerung: "ist" });
    await expect(uebernehmen(kunde, await datei({ corrects: { number: "SHOP-1042", issueDate: `${year}-01-02` } }))).rejects.toThrow(
      /nicht vor dem Start in Haben .*übernimm zuerst die Rechnung/,
    );
    await expect(
      m.korrektur.adoptKorrekturVorStartFile(
        actor,
        // @ts-expect-error unbezahlt legt Haben nur im Archiv ab
        { contactId: kunde, number: "SHOP-S-1042", issueDate: korrekturdatum, bezahlt: false },
        await datei(),
        startInHaben,
      ),
    ).rejects.toThrow();
    expect(await m.sql`select count(*)::int as n from invoices`).toEqual([{ n: 0 }]);

    await uebernehmen(kunde, await datei());
    await expect(uebernehmen(kunde, await datei())).rejects.toThrow(/SHOP-S-1042 gibt es in Haben schon/);
    await integrity();
  }, 60_000);

  it("übernimmt die Referenzen der Korrektur aus der E-Rechnung (#688)", async () => {
    const kunde = await firma({ kontenrahmen: "SKR03", versteuerung: "soll" });
    const { id } = await uebernehmen(kunde, await datei({ references: { buyerOrder: "PO-77812", contract: "RV-7", project: "P-4711" } }));
    const [beleg] = await m.sql`select buyer_order_reference, contract_reference, project_reference from invoices where id = ${id}`;
    expect(beleg).toEqual({ buyer_order_reference: "PO-77812", contract_reference: "RV-7", project_reference: "P-4711" });
  }, 60_000);

  // #3293: Die Meldung gehört ans Feld „Kunde“; der Vorschlag nennt die Belegart für die Aufschrift des Knopfs
  it("nennt ohne Kunden das Feld contactId", async () => {
    await firma({ kontenrahmen: "SKR03", versteuerung: "soll" });
    await expect(uebernehmen("00000000-0000-4000-8000-000000000000", await datei())).rejects.toMatchObject({
      message: "Der Kunde fehlt.",
      felder: ["contactId"],
    });
  });

  it("Vorschlag beim Einlesen: erkennt die Korrektur zu einer Rechnung vor dem Start, über die REST-API nur als Hinweis", async () => {
    await firma({ kontenrahmen: "SKR04", versteuerung: "ist" });
    const formular = await m.foreign.foreignInvoiceProposal(await datei(), null, startInHaben);
    expect(formular).toMatchObject({ number: "SHOP-S-1042", issueDate: korrekturdatum, warnings: [], cancels: null });
    expect(formular.vorStart).toEqual({
      number: "SHOP-1042",
      issueDate: rechnungsdatum,
      start,
      behandlung: "regulaer",
      typeCode: "381",
      gross: -29_90,
      versteuerung: "ist",
      minderung: [{ rate: 1900, net: -25_13, tax: -4_77 }],
      problem: null,
    });
    // Rechnung nach dem Start: der Grund steht schon vor dem Klick da
    const danach = await m.foreign.foreignInvoiceProposal(await datei({ corrects: { number: "SHOP-1042", issueDate: `${year}-01-02` } }), null, startInHaben);
    expect(danach.vorStart?.problem).toMatch(/übernimm zuerst die Rechnung/);
    const api = await m.foreign.foreignInvoiceProposal(await datei());
    expect(api).toMatchObject({ cancels: null, vorStart: null, warnings: [expect.stringMatching(/Storno oder eine Korrektur zu SHOP-1042/)] });
  }, 60_000);

  // 25,13 € netto + 4,77 € Steuer + 0,01 € Rundung = 29,91 €; Haben selbst schreibt keinen Rundungsbetrag, das Shopsystem tut es
  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "%s, %s: der Rundungsbetrag (BT-114) zählt zu Vorschlag, Korrektur und Rückzahlung (#4610)",
    async (kontenrahmen, versteuerung) => {
      const a = ACCOUNTS[kontenrahmen];
      const kunde = await firma({ kontenrahmen, versteuerung });
      const file = await mitRundungsbetrag("0.01");
      const formular = await m.foreign.foreignInvoiceProposal(file, null, startInHaben);
      expect(formular.vorStart).toMatchObject({ gross: -29_91, minderung: [{ rate: 1900, net: -25_14, tax: -4_77 }], problem: null });
      const { id } = await uebernehmen(kunde, file);
      expect(await m.sql`select net::int, tax::int, gross::int from invoices where id = ${id}`).toEqual([{ net: -25_14, tax: -4_77, gross: -29_91 }]);
      await zurueckzahlen(id, 29_91);
      expect(await salden(kontenrahmen)).toEqual({ [a.erloese[1900]]: 25_14, [a.ust[1900]]: 4_77 });
      await integrity();
    },
    60_000,
  );

  it("lehnt einen Rundungsbetrag ab einem Euro ab (#4610)", async () => {
    const kunde = await firma({ kontenrahmen: "SKR03", versteuerung: "soll" });
    await expect(uebernehmen(kunde, await mitRundungsbetrag("1.00"))).rejects.toThrow(/BT-114/);
    expect(await m.sql`select 1 from invoices`).toHaveLength(0);
  }, 60_000);
});

/** Die Korrektur als XML mit Rundungsbetrag (BT-114) */
async function mitRundungsbetrag(betrag: string) {
  const { xml } = await buildEInvoice({
    ...sampleDocument({ kind: "storno", number: "SHOP-S-1042", lines: [webdesign] }),
    issueDate: korrekturdatum,
    dueDate: korrekturdatum,
    serviceFrom: `${year - 1}-12-01`,
    serviceTo: rechnungsdatum,
    corrects: { number: "SHOP-1042", issueDate: rechnungsdatum },
  });
  const mit = xml.replace("<ram:GrandTotalAmount>", `<ram:RoundingAmount>${betrag}</ram:RoundingAmount><ram:GrandTotalAmount>`);
  return { bytes: new TextEncoder().encode(mit), filename: "SHOP-S-1042.xml", mimeType: "application/xml" };
}
