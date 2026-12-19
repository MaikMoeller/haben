import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "./test-kontierung.ts";

/*
 * Laut KI gar kein Beleg (#2353): Die KI-Auslesung ist gemockt, geprüft wird der Weg durch applyFields bis in die
 * Belegliste. Beilagen wie AGB oder Kataloge bekommen keinen Vorschlag und stehen unter „Kein Beleg“.
 */

vi.mock("./extraction.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./extraction.ts")>();
  return { ...original, extractionAvailable: vi.fn(() => true), extractDocument: vi.fn() };
});

const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46];

/*
 * Erfundenes Paar in der gemessenen Form aus der Abnahme (#3007, #3011): neunstellige Vertragsnummer, die gedruckte
 * Nummer ist zwanzigstellig und beginnt mit ihr. Die echten Nummern gehören nicht in ein öffentliches Repo.
 */
const GEMESSEN = { rechnungsnummer: "042 771 088 660 417 280 55", vertragsnummer: "042 771 088" } as const;

describe.skipIf(!testDatabaseUrl)("Laut KI kein Beleg (Postgres, #2353)", () => {
  let documents: typeof import("./documents.ts");
  let positionen: typeof import("./positionen.ts");
  let extraction: typeof import("./extraction.ts");
  let liste: typeof import("./belegliste.ts");
  let suche: typeof import("./search.ts");
  let keinBeleg: typeof import("./kein-beleg.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./documents.ts");
    positionen = await import("./positionen.ts");
    extraction = await import("./extraction.ts");
    liste = await import("./belegliste.ts");
    suche = await import("./search.ts");
    keinBeleg = await import("./kein-beleg.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma() {
    await leeren(sql)`truncate document_cancellations, vat_returns, write_offs, allocations, cash_entries, asset_depreciations, assets,
      journal_lines, journal_entries, document_splits, document_amounts, documents, exchange_rates, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, kleinunternehmer)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'ist', 'SKR03', false)`;
  }

  /** Antwort der KI; ohne `keinBeleg` wie eine ältere Antwort vor #2353 */
  const antwort = (keinBeleg?: boolean, hinweis: string | null = null) => ({
    lieferant: "Beispiel Lieferant GmbH",
    lieferantUstId: null,
    empfaenger: null,
    empfaengerUstId: null,
    rechnungsnummer: keinBeleg ? null : `R-${++seq}`,
    belegdatum: keinBeleg ? null : "2026-10-30",
    faelligAm: null,
    waehrung: "EUR",
    istGutschrift: false,
    // Auch wenn die KI bei einer Beilage Beträge liefert (etwa Preise aus einem Katalog), schlägt Haben nichts vor
    betraege: [{ steuersatz: "19" as const, netto: "100.00", steuer: "19.00" }],
    brutto: "119.00",
    kategorie: "edv" as const,
    hinweis,
    ...(keinBeleg === undefined ? {} : { keinBeleg }),
  });

  async function hochladen(ki: import("./extraction.ts").Extraction, name: string) {
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({ extraction: ki, fields: extraction.toFields(ki) });
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, ++seq]), filename: name });
    return { id, ...(await stand(id)) };
  }

  /** Liste, Schnellsuche und Detailseite lesen dieselbe Regel; weichen sie ab, ist keinBeleg undefined */
  async function stand(id: string) {
    const [doc] = await sql<
      { extraction_error: string | null; gross: number; invoice_number: string | null; document_date: string | null }[]
    >`select extraction_error, gross, invoice_number, document_date::text from documents where id = ${id}`;
    const kategorien = ((await positionen.positionenJeBeleg([id])).get(id) ?? []).map((p) => p.category);
    const inListe = (await liste.listDocuments()).find((d) => d.id === id)?.keinBeleg;
    const inSuche = (await suche.searchDocuments({ id })).hits[0]?.keinBeleg;
    const amBeleg = (await keinBeleg.belegErkennung(id)).keinBeleg;
    const einig = inListe === inSuche && inSuche === amBeleg;
    return {
      hinweis: doc?.extraction_error ?? null,
      brutto: doc?.gross,
      rechnungsnummer: doc?.invoice_number ?? null,
      datum: doc?.document_date ?? null,
      kategorien,
      keinBeleg: einig ? inListe : undefined,
    };
  }

  it("eine Beilage bekommt weder Beträge noch Kategorie, den Grund im Hinweis und steht unter „Kein Beleg“", async () => {
    await firma();
    const agb = await hochladen(antwort(true, "Allgemeine Geschäftsbedingungen, keine Rechnung."), "agb.jpg");

    expect(agb.hinweis).toBe("Laut KI kein Beleg: Allgemeine Geschäftsbedingungen, keine Rechnung.");
    // Die Preise eines Katalogs sind keine Ausgabe: nichts davon wird übernommen
    expect(agb.brutto).toBe(0);
    expect(agb.kategorien).toEqual([]);
    expect(agb.keinBeleg).toBe(true);
    const { anzahl, documents: gefiltert } = await liste.belegliste({ status: "kein-beleg" }, "SKR03");
    expect(gefiltert.map((d) => d.id)).toEqual([agb.id]);
    // Er bleibt ungebucht und zählt weiter zu „zu prüfen“
    expect(anzahl).toMatchObject({ offen: 1, keinBeleg: 1 });
  });

  it("eine Beilage verliert auch den Abrechnungsmerker, den die KI mitgelesen hat", () => {
    const gelesen = extraction.toFields({
      ...(antwort(true, "Nebenkostenabrechnung als Anlage, keine Rechnung.") as import("./extraction.ts").Extraction),
      abrechnung: { aufwand: "119.00", zahlungen: ["100.00"], saldo: "19.00" },
    });
    expect(gelesen.abrechnung).not.toBeNull();
    expect(keinBeleg.ohneBelegdaten(gelesen).abrechnung).toBeNull();
  });

  it("eine Vertragsbestätigung mit Abschlag ist kein Beleg: kein Betrag, kein Datum, keine Rechnungsnummer (#3007)", async () => {
    await firma();
    // Der Versorger bestätigt den Vertrag und kündigt den ersten Abschlag an; eine Rechnung ist das nicht
    const bestaetigung = await hochladen(
      {
        ...antwort(false, "Vertragsbestätigung mit Abschlagsinformation, keine Rechnung."),
        kuenftigeForderung: true,
        belegdatum: "2026-01-15",
        brutto: "59.50",
        betraege: [{ steuersatz: "19" as const, netto: "50.00", steuer: "9.50" }],
        rechnungsnummer: "042 771 088",
        vertragsnummer: ["042771088"],
      },
      "vertragsbestaetigung.jpg",
    );

    expect(bestaetigung.hinweis).toBe("Laut KI kein Beleg: Vertragsbestätigung mit Abschlagsinformation, keine Rechnung.");
    // Der Abschlag ist eine künftige Forderung: weder Ausgabe noch Rechnungsnummer, das Datum des Anschreibens fällt weg
    expect(bestaetigung.brutto).toBe(0);
    expect(bestaetigung.kategorien).toEqual([]);
    expect(bestaetigung.rechnungsnummer).toBe("");
    expect(bestaetigung.datum).toBeNull();
    expect(bestaetigung.keinBeleg).toBe(true);
    const { documents: gefiltert } = await liste.belegliste({ status: "kein-beleg" }, "SKR03");
    expect(gefiltert.map((d) => d.id)).toEqual([bestaetigung.id]);
  });

  it("eine Abschlagsrechnung mit eigener Rechnungsnummer bleibt ein Beleg (#3007)", async () => {
    await firma();
    // Derselbe angekündigte Betrag, aber als Rechnung mit Nummer, Datum und Leistung: die wird gebucht
    const abschlag = await hochladen(
      { ...antwort(false), kuenftigeForderung: true, rechnungsnummer: "2026-0815", vertragsnummer: [GEMESSEN.vertragsnummer] },
      "abschlagsrechnung.jpg",
    );

    expect(abschlag.keinBeleg).toBe(false);
    expect(abschlag.rechnungsnummer).toBe("2026-0815");
    expect(abschlag.brutto).toBe(11_900);
    expect(abschlag.kategorien).toEqual(["edv"]);
  });

  it("ein Listentreffer lässt die Nummer stehen, wenn keine künftige Forderung gemeldet ist (#3011)", async () => {
    await firma();
    // Dieselbe Nummer wie in der Liste, ohne Trennzeichen gelesen, aber ohne künftige Forderung: der Vergleich gilt nur bei true
    const rechnung = await hochladen(
      {
        ...antwort(false),
        kuenftigeForderung: false,
        rechnungsnummer: "042771088",
        vertragsnummer: ["9 876 543", GEMESSEN.vertragsnummer],
      },
      "rechnung-mit-listennummer.jpg",
    );

    expect(rechnung.keinBeleg).toBe(false);
    expect(rechnung.rechnungsnummer).toBe("042771088");
    expect(rechnung.brutto).toBe(11_900);
    expect(rechnung.hinweis).toBeNull();
  });

  it("eine als Rechnungsnummer beschriftete Nummer mit dem gemessenen Paar bleibt ein Beleg mit Hinweis (#3011)", async () => {
    await firma();
    // Das gemessene Paar aus der Abnahme: die gedruckte Nummer beginnt mit der Vertragsnummer und ist länger. Steht sie
    // auf dem Schreiben als Rechnungsnummer, entscheidet die Beschriftung: es bleibt ein Beleg, der Hinweis sagt, dass
    // das Schreiben nichts abrechnet.
    const fremd = await hochladen(
      { ...antwort(false), kuenftigeForderung: true, rechnungsnummer: GEMESSEN.rechnungsnummer, vertragsnummer: [GEMESSEN.vertragsnummer] },
      "rechnungsnummer-gemessen.jpg",
    );

    expect(fremd.hinweis).toBe("Angekündigter Abschlag, keine abgerechnete Leistung.");
    expect(fremd.keinBeleg).toBe(false);
    expect(fremd.rechnungsnummer).toBe(GEMESSEN.rechnungsnummer);
    expect(fremd.brutto).toBe(11_900);
  });

  it("ein Anschreiben mit eigener Rechnungsnummer bleibt ein Beleg, der Hinweis nennt den angekündigten Abschlag (#3011)", async () => {
    await firma();
    // Die Nummer steht als Rechnungsnummer auf dem Schreiben, nicht als Kunden- oder Zählernummer: also ein Beleg; der
    // Hinweis sagt, dass das Schreiben nichts abrechnet, der Nutzer entscheidet über den Betrag
    const ankuendigung = await hochladen(
      { ...antwort(false), kuenftigeForderung: true, rechnungsnummer: "2026-0815", vertragsnummer: ["042 771 088"] },
      "ankuendigung.jpg",
    );

    expect(ankuendigung.hinweis).toBe("Angekündigter Abschlag, keine abgerechnete Leistung.");
    expect(ankuendigung.keinBeleg).toBe(false);
    expect(ankuendigung.rechnungsnummer).toBe("2026-0815");
    expect(ankuendigung.brutto).toBe(11_900);
    expect(ankuendigung.kategorien).toEqual(["edv"]);
  });

  it("ein Abschlagsplan mit ausgewiesener Steuer bleibt Beleg und trägt den Hinweis zusätzlich (B3 zu #3011)", async () => {
    await firma();
    // Der reale Fall: Das Willkommensschreiben beziffert den ersten Abschlag mit Entgelt und 19 % USt. und druckt die
    // Nummer mit dem gemessenen Paar (länger als die Vertragsnummer, die Vertragsnummer ist ihr Anfang). Die Auslesung
    // meldet deshalb keine künftige Forderung und erfasst das Schreiben als Beleg. Der Hinweis sagt zusätzlich, dass
    // darin keine Leistung abgerechnet ist; der Satz der KI bleibt daneben stehen, er erklärt die Einordnung.
    const plan = await hochladen(
      {
        ...antwort(false, "Willkommensschreiben mit Abschlagsplan; der Abschlag ist als Entgelt mit 19 % USt. ausgewiesen, daher als Beleg erfasst."),
        kuenftigeForderung: false,
        abschlagszahlung: true,
        rechnungsnummer: GEMESSEN.rechnungsnummer,
        vertragsnummer: [GEMESSEN.vertragsnummer],
      },
      "abschlagsplan.jpg",
    );

    expect(plan.keinBeleg).toBe(false);
    expect(plan.rechnungsnummer).toBe(GEMESSEN.rechnungsnummer);
    expect(plan.brutto).toBe(11_900);
    expect(plan.hinweis).toBe(
      "Angekündigter Abschlag, keine abgerechnete Leistung. · Willkommensschreiben mit Abschlagsplan; der Abschlag ist als Entgelt mit 19 % USt. ausgewiesen, daher als Beleg erfasst.",
    );
  });

  it("der Mietvertrag ohne jeden Betrag bleibt kein Beleg (#3007, Gegenprobe)", async () => {
    await firma();
    const mietvertrag = await hochladen({ ...antwort(true, "Mietvertrag ohne Beträge."), betraege: [], brutto: null }, "mietvertrag.jpg");

    expect(mietvertrag.hinweis).toBe("Laut KI kein Beleg: Mietvertrag ohne Beträge.");
    expect(mietvertrag.brutto).toBe(0);
    expect(mietvertrag.kategorien).toEqual([]);
    expect(mietvertrag.rechnungsnummer).toBe("");
    expect(mietvertrag.keinBeleg).toBe(true);
  });

  it("ein Vertrag ohne Datum bekommt das Datum vom Anfang des Dateinamens (#3389)", async () => {
    await firma();
    const mietvertrag = await hochladen({ ...antwort(true, "Mietvertrag ohne Beträge."), betraege: [], brutto: null }, "2022-07-06 mietvertrag.jpg");

    expect(mietvertrag.keinBeleg).toBe(true);
    expect(mietvertrag.datum).toBe("2022-07-06");
  });

  it("bei „kein Beleg“ gilt das Datum aus dem Dateinamen, auch wenn die KI ein Datum gelesen hat (#3389)", async () => {
    await firma();
    // Die KI las das Datum des Anschreibens; das verwirft „kein Beleg“, der Dateiname nennt das Datum des Vertrags
    const angebot = await hochladen({ ...antwort(true, "Angebot, keine Rechnung."), belegdatum: "2026-10-30" }, "2022-07-06 angebot.jpg");

    expect(angebot.keinBeleg).toBe(true);
    expect(angebot.datum).toBe("2022-07-06");
  });

  it("ein Dateiname ohne gültigen Kalendertag am Anfang lässt das Datum leer (#3389)", async () => {
    await firma();
    // Kein Datum, einen Tag gibt es nicht, oder direkt nach dem Tag folgt eine Ziffer (2022-07-061): nichts wird geraten
    for (const name of ["mietvertrag.jpg", "2022-13-40 mietvertrag.jpg", "2022-02-30 mietvertrag.jpg", "2022-07-061 mietvertrag.jpg"]) {
      const beleg = await hochladen({ ...antwort(true, "Mietvertrag ohne Beträge."), betraege: [], brutto: null }, name);
      expect(beleg.datum).toBeNull();
    }
  });

  it("ein Beleg ohne „kein Beleg“ übernimmt kein Datum aus dem Dateinamen (#3389)", async () => {
    await firma();
    const rechnung = await hochladen(antwort(false), "2022-07-06 rechnung.jpg");
    expect(rechnung.datum).toBe("2026-10-30");
    // Auch ohne gelesenes Datum bleibt ein gewöhnlicher Beleg leer; der Rückfall gilt nur für „kein Beleg“
    const ohneDatum = await hochladen({ ...antwort(false), belegdatum: null }, "2022-07-06 rechnung-ohne-datum.jpg");
    expect(ohneDatum.datum).toBeNull();
  });

  it("Hinweise zu den verworfenen Beträgen und zur Währung fallen weg, nur der Grund bleibt", async () => {
    await firma();
    const katalog = await hochladen({ ...antwort(true, "Katalog mit Preisen."), waehrung: "USD", brutto: "250.00" }, "katalog-usd.jpg");
    expect(katalog.hinweis).toBe("Laut KI kein Beleg: Katalog mit Preisen.");
    expect(katalog.keinBeleg).toBe(true);
  });

  it("eine Rechnung und eine ältere Antwort ohne das Feld bleiben, wie sie waren", async () => {
    await firma();
    const rechnung = await hochladen(antwort(false), "rechnung.jpg");
    const alt = await hochladen(antwort(), "alt.jpg");

    for (const beleg of [rechnung, alt]) {
      expect(beleg.hinweis).toBeNull();
      expect(beleg.kategorien).toEqual(["edv"]);
      expect(beleg.keinBeleg).toBe(false);
    }
    const { anzahl } = await liste.belegliste({}, "SKR03");
    expect(anzahl).toMatchObject({ offen: 2, keinBeleg: 0 });
  });

  it("neu ausgelesen oder fehlgeschlagen gilt die alte Einschätzung nicht mehr", async () => {
    await firma();
    const { id } = await hochladen(antwort(true, "Katalog."), "katalog.jpg");
    for (const status of ["wartet", "laeuft", "fehler"]) {
      await sql`update documents set extraction_status = ${status} where id = ${id}`;
      expect((await stand(id)).keinBeleg).toBe(false);
    }
  });

  const vonHand = (amounts: { taxRate: 1900; net: number; tax: number }[]) => ({
    supplierName: "Beispiel Lieferant GmbH",
    supplierUstId: "",
    invoiceNumber: amounts.length > 0 ? "R-99" : "",
    documentDate: amounts.length > 0 ? "2026-10-30" : null,
    dueDate: null,
    category: amounts.length > 0 ? ("edv" as const) : null,
    payment: "bank" as const,
    note: "Beilage zu R-12",
    amounts,
  });

  it("mit Beträgen von Hand gespeichert ist es ein Beleg, wenn die KI sich geirrt hat; Einschätzung und Hinweis fallen weg", async () => {
    await firma();
    const { id } = await hochladen(antwort(true, "Angebot, keine Rechnung."), "angebot.jpg");
    await documents.updateDocument(actor, id, mitKontierung(vonHand([{ taxRate: 1900, net: 10_000, tax: 1_900 }])));
    expect(await stand(id)).toMatchObject({ keinBeleg: false, hinweis: null });
  });

  it("nur eine Notiz an einer Beilage ändert nichts an der Einschätzung", async () => {
    await firma();
    const { id } = await hochladen(antwort(true, "Allgemeine Geschäftsbedingungen."), "agb-notiz.jpg");
    await documents.updateDocument(actor, id, mitKontierung(vonHand([])));
    expect(await stand(id)).toMatchObject({ keinBeleg: true, hinweis: "Laut KI kein Beleg: Allgemeine Geschäftsbedingungen." });
  });

  it("erkennt Haben die eigene Ausgangsrechnung, geht deren Hinweis vor und Nummer und Beträge bleiben", async () => {
    await firma();
    await sql`update company set ust_id = 'DE123456789' where id = 1`;
    const eigene = {
      ...antwort(true, "Rechnung an einen Kunden."),
      lieferant: "Testfirma",
      lieferantUstId: "DE123456789",
      rechnungsnummer: "A-2026-7",
    };
    const beleg = await hochladen(eigene, "eigene.jpg");
    expect(beleg.hinweis).toMatch(/^Das ist eine eigene Ausgangsrechnung/);
    expect(beleg.hinweis).not.toContain("Laut KI kein Beleg");
    expect(beleg.keinBeleg).toBe(false);
    expect(beleg).toMatchObject({ rechnungsnummer: "A-2026-7", brutto: 11_900 });
  });
});
