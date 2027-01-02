import type { Kontenrahmen, Zeitraum } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";
import type { PlanEingabe } from "./plan-speicher.ts";

vi.mock("../../today.ts", () => ({ today: () => "2026-12-24" }));

/*
 * Vergleich der BWA mit dem gespeicherten Plan (#1611): Form 43 im Einzelunternehmen (SKR04, Soll) und Form 01 in der GmbH
 * (SKR03, Wirtschaftsjahr ab Oktober), dazu Rumpfjahr und Export. Form 43 mit SKR03 und Form 01 mit SKR04 prüft mcp/bwa.test.ts.
 * Alle Daten sind erfunden.
 */
describe.skipIf(!testDatabaseUrl)("BWA im Vergleich mit dem Plan (Postgres, #1611)", () => {
  let sql: postgres.Sql;
  let auswertungen: typeof import("./index.ts");
  let documents: typeof import("../belege/documents.ts");
  let ledger: typeof import("../buchhaltung/ledger.ts");
  let bwa: typeof import("./bwa.ts");
  const actor = "test-user";
  let docSeq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    auswertungen = await import("./index.ts");
    documents = await import("../belege/documents.ts");
    ledger = await import("../buchhaltung/ledger.ts");
    bwa = await import("./bwa.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(rechtsform: string, kontenrahmen: Kontenrahmen, { beginn = 1, gruendung = null as string | null } = {}) {
    await leeren(sql)`truncate business_plan_values, business_plans, journal_lines, journal_entries, document_amounts, documents, assets, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform,
                                   wirtschaftsjahr_beginn, founded_on)
      values (1, 'Nordlicht', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', ${kontenrahmen}, 'soll', ${rechtsform},
              ${beginn}, ${gruendung})`;
  }

  /** Beleg über EDV-Wartung (Zeile Instandhaltung), privat bezahlt: Abfluss am Belegdatum */
  async function beleg(date: string, net: number) {
    docSeq++;
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, docSeq, 16, 11]), filename: `p${docSeq}.jpg` });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Rechenzentrum Süd",
        supplierUstId: "",
        invoiceNumber: `P${docSeq}`,
        documentDate: date,
        dueDate: null,
        category: "edv",
        payment: "privat",
        note: "",
        amounts: [{ taxRate: 1900, net, tax: Math.round(net * 0.19) }],
        privateShare: 0,
        reverseCharge: null,
      }),
    );
    await documents.bookDocument(actor, id);
  }

  async function buchen(date: string, soll: string, haben: string, betrag: number) {
    const { withActor } = await import("../../db/actor.ts");
    await withActor(actor, async (tx) =>
      ledger.post(tx, await ledger.openBooks(tx), {
        date,
        description: "Erfundene Buchung",
        sourceType: "document",
        sourceId: crypto.randomUUID(),
        lines: [
          { account: soll, debit: betrag, credit: 0, taxCode: null },
          { account: haben, debit: 0, credit: betrag, taxCode: null },
        ],
      }),
    );
  }

  type Zeile = PlanEingabe["zeilen"][number];
  const zeile = (kostenart: Zeile["kostenart"], betraege: number[], rest: Partial<Zeile> = {}): Zeile => ({
    ...{ kostenart, herkunft: "vorjahr", herkunftId: null, bezeichnung: "", basis: null, betraege, ausgenommen: null },
    ...rest,
  });
  const jeMonat = (betrag: number, monate = 12) => Array<number>(monate).fill(betrag);
  const planen = (jahr: number, zeilen: Zeile[]) =>
    auswertungen.planAnlegen(actor, jahr, {
      basis: { von: "2025-01-01", bis: "2025-12-31" },
      verteilung: "gleichmaessig",
      regler: 500,
      reglerJeKostenart: {},
      zeilen,
    });

  const bericht = (zeitraum: Zeitraum) => bwa.bwaBericht(zeitraum, "plan");
  type Bericht = Awaited<ReturnType<typeof bericht>>;
  const wert = (b: Bericht, key: string) => b.zeilen.find((z) => z.key === key)!;
  const MAERZ = { von: "2026-03-01", bis: "2026-03-31" };

  it("Einzelunternehmen (SKR04): Plan im Monat, kumuliert und offen im Jahr, das Ergebnis ohne Vorsteuer, Herkunft je Zeile", async () => {
    await firma("einzelunternehmen", "SKR04");
    await beleg("2026-01-10", 40_000);
    await beleg("2026-03-05", 25_000);
    await planen(2026, [zeile("instandhaltung", jeMonat(20_000)), zeile("raum", jeMonat(50_000), { herkunft: "hand" })]);
    const b = await bericht(MAERZ);
    expect(b).toMatchObject({ vergleichArt: "plan", vergleich: MAERZ, vergleichKumuliert: { von: "2026-01-01", bis: "2026-03-31" }, vergleichHinweis: null });
    expect(wert(b, "instandhaltung")).toMatchObject({
      ...{ betrag: 25_000, vergleich: 20_000, abweichung: { betrag: 5_000, prozent: 2_500 } },
      ...{ kumuliert: 65_000, vergleichKumuliert: 60_000 },
      plan: { richtung: { text: "Über Plan", bewertung: "schlechter" }, offen: 175_000 },
    });
    // Nur geplant: Der ganze Jahresplan ist noch offen. Nur dieser Plan-Vergleich
    // lässt bei Ist-Betrag 0 und Vergleich ungleich 0 die Prozentabweichung entfallen.
    expect(wert(b, "raum")).toMatchObject({ betrag: 0, vergleich: 50_000, abweichung: { prozent: null }, plan: { offen: 600_000 } });
    // 0 − 250 € statt des Ergebnisses mit 47,50 € Vorsteuer
    expect(wert(b, "ergebnisOhneUst")).toMatchObject({ betrag: -25_000, vergleich: -70_000, plan: { richtung: { text: "Über Plan", bewertung: "besser" } } });
    for (const key of ["vorsteuer", "umsatzsteuer", "summeAusgaben", "ergebnis", "gewinnEuer"])
      expect(wert(b, key), key).toMatchObject({ vergleich: null, vergleichKumuliert: null, abweichung: null, plan: { richtung: null, offen: null } });
    expect(wert(b, "vorsteuer").betrag).toBe(4_750);
    expect(b.plan).toEqual({
      hinweise: [],
      herkunft: {
        instandhaltung: [{ herkunft: "Bisherige Buchungen 2025, +5,0\u00a0%", bezeichnung: "", betrag: 20_000 }],
        raum: [{ herkunft: "Von Hand", bezeichnung: "", betrag: 50_000 }],
      },
    });
    // Der Record folgt hier der Eingabe instandhaltung → raum, die Form 43 exportiert raum → instandhaltung.
    const exportAuswahl = { zeitraum: MAERZ, vergleich: "plan" as const, leer: false };
    const exportBericht = await auswertungen.bwaExport(exportAuswahl, "2026-04-03");
    expect(exportBericht.planHerkunft).toEqual(b.plan!.herkunft);
    const exportCsv = await auswertungen.bwaDatei(exportAuswahl, "csv", "2026-04-03");
    const csv = exportCsv.format === "csv" ? exportCsv.csv : "";
    const block = csv.slice(csv.indexOf("Planherkunft"));
    const raum = block.indexOf("Raumkosten;Von Hand");
    const instandhaltung = block.indexOf("Bisherige Buchungen 2025");
    expect(raum).toBeGreaterThanOrEqual(0);
    expect(instandhaltung).toBeGreaterThan(raum);
    // „Warum?“ zerlegt nach Kontakt; ein Plan hat keine Kontakte
    expect(await bwa.bwaWarum(MAERZ, "plan", "instandhaltung")).toBeNull();
    // Die anderen Vergleiche haben weder die Zeile noch die Spalten
    const vorjahr = await bwa.bwaBericht(MAERZ, "vorjahr");
    expect(wert(vorjahr, "ergebnisOhneUst")).toBeUndefined();
    expect(vorjahr.plan).toBeNull();
    expect(wert(vorjahr, "raum")).not.toHaveProperty("plan");
  }, 60_000);

  it("ausdrückliche manuelle 0 bleibt im Bericht sowie in CSV und PDF-Daten sichtbar", async () => {
    await firma("einzelunternehmen", "SKR04");
    await planen(2026, [zeile("raum", jeMonat(0), { herkunft: "hand", bezeichnung: "Nullplan" })]);
    const b = await bericht(MAERZ);
    expect(b.plan?.herkunft).toEqual({ raum: [{ herkunft: "Von Hand", bezeichnung: "Nullplan", betrag: 0 }] });

    const auswahl = { zeitraum: MAERZ, vergleich: "plan" as const, leer: true };
    const exportBericht = await auswertungen.bwaExport(auswahl, "2026-04-03");
    expect(exportBericht.planHerkunft).toEqual(b.plan!.herkunft);
    const csvDatei = await auswertungen.bwaDatei(auswahl, "csv", "2026-04-03");
    expect(csvDatei.format === "csv" && csvDatei.csv).toContain("Raumkosten;Von Hand;Nullplan;0,00");
    const { bwaPdfData } = await import("@haben/dokumente");
    expect(bwaPdfData(exportBericht).planHerkunft).toEqual([{ zeile: "Raumkosten", herkunft: "Von Hand", bezeichnung: "Nullplan", betrag: "0,00" }]);
  }, 60_000);

  it("Ist-Betrag 0: ohne Prozent nur im Plan, Vorjahr und Vorperiode bleiben bei −100 %", async () => {
    await firma("einzelunternehmen", "SKR04");
    await beleg("2025-02-05", 50_000);
    await beleg("2026-01-10", 40_000);
    await planen(2026, [zeile("instandhaltung", jeMonat(20_000))]);
    const februar = { von: "2026-02-01", bis: "2026-02-28" };

    const planBericht = await bericht(februar);
    expect(wert(planBericht, "instandhaltung")).toMatchObject({
      betrag: 0,
      vergleich: 20_000,
      abweichung: { betrag: -20_000, prozent: null },
    });
    const vorjahr = await bwa.bwaBericht(februar, "vorjahr");
    expect(wert(vorjahr, "instandhaltung")).toMatchObject({
      betrag: 0,
      vergleich: 50_000,
      abweichung: { betrag: -50_000, prozent: -10_000 },
    });
    const vorperiode = await bwa.bwaBericht(februar, "vorperiode");
    expect(wert(vorperiode, "instandhaltung")).toMatchObject({
      betrag: 0,
      vergleich: 40_000,
      abweichung: { betrag: -40_000, prozent: -10_000 },
    });
  }, 60_000);

  it("ohne Plan und bei angebrochenem Monat: ein Hinweis, keine Spalten mit Nullen, auch im Export", async () => {
    await firma("einzelunternehmen", "SKR04");
    await beleg("2026-03-05", 25_000);
    const ohne = await bericht(MAERZ);
    expect(ohne).toMatchObject({
      vergleich: null,
      vergleichKumuliert: null,
      plan: null,
      vergleichHinweis: expect.stringMatching(/Für 2026 gibt es noch keinen Plan/),
    });
    expect(wert(ohne, "instandhaltung")).toMatchObject({ betrag: 25_000, vergleich: null, abweichung: null });
    expect(wert(ohne, "ergebnisOhneUst")).toBeUndefined();
    await planen(2026, [zeile("instandhaltung", jeMonat(20_000))]);
    const zeitraum = { von: "2026-03-01", bis: "2026-03-15" };
    expect(await bericht(zeitraum)).toMatchObject({ vergleich: null, vergleichHinweis: expect.stringMatching(/ganze Monate/) });
    const datei = await auswertungen.bwaDatei({ zeitraum, vergleich: "plan", leer: false }, "csv", "2026-04-03");
    const csv = datei.format === "csv" ? datei.csv : "";
    expect(csv).toContain("Vergleich;Plan entfällt, siehe Hinweise");
    expect(csv).toMatch(/Hinweis;.*ganze Monate/);
  }, 60_000);

  it("GmbH (SKR03) mit Wirtschaftsjahr ab Oktober: Plan des Wirtschaftsjahres, Bestandsveränderungen als Hinweis, CSV und PDF wie die Seite", async () => {
    await firma("gmbh", "SKR03", { beginn: 10 });
    await buchen("2025-10-05", "0730", "8400", 300_000);
    await buchen("2025-11-05", "0730", "8400", 90_000);
    await planen(2026, [zeile("erloese", [100_000, 200_000, ...jeMonat(50_000, 10)])]);
    const november = { von: "2025-11-01", bis: "2025-11-30" };
    const b = await bericht(november);
    expect(wert(b, "umsatzerloese")).toMatchObject({
      ...{ betrag: 90_000, vergleich: 200_000, kumuliert: 390_000, vergleichKumuliert: 300_000 },
      // 8.000 € im Jahr geplant
      plan: { richtung: { text: "Unter Plan", bewertung: "schlechter" }, offen: 410_000 },
    });
    expect(b.plan!.hinweise).toEqual([]);

    // Oktober gehört noch dazu, September schon zum Vorjahr ohne Plan
    expect((await bericht({ von: "2025-09-01", bis: "2025-09-30" })).vergleichHinweis).toMatch(/Für 2024\/25 gibt es noch keinen Plan/);
    expect((await bericht({ von: "2025-09-01", bis: "2025-10-31" })).vergleichHinweis).toMatch(/mehrere Wirtschaftsjahre/);

    await buchen("2025-11-30", "7140", "8980", 10_000);
    const mitBestand = await bericht(november);
    expect(wert(mitBestand, "bestandsveraenderungen")).toMatchObject({ betrag: 10_000, vergleich: null });
    expect(wert(mitBestand, "gesamtleistung")).toMatchObject({ betrag: 100_000, vergleich: 200_000 });
    expect(mitBestand.plan!.hinweise).toEqual([expect.stringMatching(/^Nicht geplant: Bestandsveränderungen/)]);

    const auswahl = { zeitraum: november, vergleich: "plan" as const, leer: false };
    const e = await auswertungen.bwaExport(auswahl, "2026-04-03");
    expect(e.zeilen).toEqual(mitBestand.zeilen);
    expect(e.vergleichHinweise).toEqual(mitBestand.plan!.hinweise);
    expect(e).toMatchObject({ planHerkunft: mitBestand.plan!.herkunft });
    const datei = await auswertungen.bwaDatei(auswahl, "csv", "2026-04-03");
    expect(datei.format === "csv" && datei.csv).toContain("Umsatzerlöse;900,00;90,00;2000,00;-1100,00;-55,00;Unter Plan;3900,00;3000,00;4100,00");
    const pdf = await auswertungen.bwaDatei(auswahl, "pdf", "2026-04-03");
    expect(pdf.format === "pdf" && pdf.pdf.length).toBeGreaterThan(1_000);
  }, 60_000);

  it("Rumpfjahr: nur die Monate ab der Gründung, das ganze Jahr als Jahresplan", async () => {
    await firma("ug", "SKR04", { gruendung: "2026-10-15" });
    await buchen("2026-10-20", "3510", "4400", 30_000);
    await planen(2026, [zeile("erloese", [10_000, 20_000, 30_000])]);
    for (const von of ["2026-10-01", "2026-10-15"])
      expect(wert(await bericht({ von, bis: "2026-10-31" }), "umsatzerloese"), von).toMatchObject({ vergleich: 10_000, plan: { offen: 30_000 } });
    expect(wert(await bericht({ von: "2026-01-01", bis: "2026-12-31" }), "umsatzerloese")).toMatchObject({ betrag: 30_000, vergleich: 60_000 });
    expect((await bericht(MAERZ)).vergleichHinweis).toMatch(/nur 15\.10\.2026–31\.12\.2026/);
  }, 60_000);

  it("nach einer Umstellung des Wirtschaftsjahres: Vergleich mit Hinweis, dass der Plan nicht das ganze Jahr deckt", async () => {
    await firma("gmbh", "SKR04");
    await planen(2026, [zeile("erloese", jeMonat(10_000))]);
    await sql`update company set wirtschaftsjahr_beginn = 10 where id = 1`;
    const b = await bericht(MAERZ);
    // Oktober bis Dezember 2025 fehlen im Plan: kumuliert und im Jahr nur Januar bis September
    expect(wert(b, "umsatzerloese")).toMatchObject({ vergleich: 10_000, vergleichKumuliert: 30_000, plan: { offen: 90_000 } });
    expect(b.plan!.hinweise).toEqual([expect.stringMatching(/Wirtschaftsjahr.*geändert/)]);
  }, 60_000);
});
