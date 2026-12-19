import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";

/*
 * Eine Abrechnung über einen Zeitraum speichern, wenn mehrere Kostenpositionen denselben Steuersatz tragen (#3080):
 * `document_amounts` trägt je Beleg und Satz genau eine Zeile (unique index `document_amounts_rate`). Die Beträge
 * entstehen aus den Kostenpositionen — mit Fläche steht neben jeder Position ihre Entnahme —, und bisher fiel je
 * Position eine Zeile an: dreizehn Positionen zu 0 % ergaben dreizehn Zeilen, und das Speichern brach am Index ab.
 * Gespeichert wird die Aufstellung unverändert, die Beträge je Satz zusammengefasst (Netto und Steuer addiert).
 * Alle Beträge dieser Datei sind erfunden.
 */

describe.skipIf(!testDatabaseUrl)("Abrechnung: Beträge je Steuersatz, nicht je Kostenposition (Postgres, #3080)", () => {
  let documents: typeof import("./index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma() {
    await leeren(sql)`truncate document_cancellations, vat_returns, write_offs, allocations, cash_entries, asset_depreciations, assets,
      journal_lines, journal_entries, document_splits, document_amounts, documents, exchange_rates, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, kleinunternehmer, private_shares)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'ist', 'SKR03', false, '{}'::jsonb)`;
  }

  type Eingabe = Parameters<typeof documents.updateDocument>[2];
  type Merker = NonNullable<Eingabe["abrechnung"]>;

  /** Kostenposition der Aufstellung; die Steuer verteilt Haben aus dem Satz */
  const position = (net: number, taxRate: number) => ({
    category: "miete" as const,
    ownAccountId: null,
    taxRate,
    net,
    tax: null,
    description: "",
    parentId: null,
  });

  /** Privatanteil nach Fläche unter einer Position: 1 von 4 Teilen betrieblich, also 75 % privat */
  const entnahme = (net: number, taxRate: number, parentId: number) => ({
    category: "privatentnahme" as const,
    ownAccountId: null,
    taxRate,
    net,
    tax: null,
    description: "",
    parentId,
    allocation: { kind: "area" as const, business: 1, total: 4 },
  });

  const eingabe = (positions: Eingabe["positions"], abrechnung: Merker) =>
    ({
      supplierName: "Beispiel Hausverwaltung",
      supplierUstId: "",
      invoiceNumber: `AW-${seq}`,
      documentDate: "2026-11-04",
      dueDate: null,
      category: null,
      ownAccountId: null,
      payment: "bank",
      note: "",
      privateShare: 0,
      reverseCharge: null,
      currency: "EUR",
      exchangeRate: null,
      positions,
      // Die Maske schickt bei einer Abrechnung keine Beträge: Der Server rechnet sie aus dem Merker
      amounts: [],
      statedGross: null,
      abrechnung,
    }) as Eingabe;

  async function speichern(positions: Eingabe["positions"], abrechnung: Merker) {
    seq++;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, seq % 256, Math.floor(seq / 256), 91]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `abrechnung-${seq}.jpg` });
    await documents.updateDocument(actor, id, eingabe(positions, abrechnung));
    return id;
  }

  /** Die Betragszeilen des Belegs, wie sie in `document_amounts` stehen */
  const betragszeilen = async (id: string) =>
    (
      await sql<{ tax_rate: number; net: string; tax: string }[]>`
      select tax_rate, net, tax from document_amounts where document_id = ${id} order by tax_rate desc`
    ).map((a) => ({ taxRate: a.tax_rate, net: Number(a.net), tax: Number(a.tax) }));

  /** Die Aufstellung, wie sie am Beleg steht: Kategorie, Netto und Verweis der Entnahme */
  const aufstellung = async (id: string) => (await documents.getDocument(id))!.positionen.map((p) => [p.category, p.net, p.parentId ?? null]);

  it("dreizehn Kostenpositionen zu 0 % ergeben eine Betragszeile (Abrechnung ohne Fläche)", async () => {
    await firma();
    // Aufwand 1.300,00 € aus dreizehn Positionen zu 0 %, Zahlungen 1.000,00 €, Nachzahlung 300,00 €
    const positions = Array.from({ length: 13 }, () => position(10_000, 0));
    const id = await speichern(positions, { aufwand: 130_000, zahlungen: [100_000], saldo: 30_000, kostensumme: 130_000, betrag: 30_000 });
    expect(await betragszeilen(id)).toEqual([{ taxRate: 0, net: 30_000, tax: 0 }]);
    // Die Aufstellung bleibt, wie sie eingegeben wurde
    expect(await aufstellung(id)).toEqual(positions.map((p) => ["miete", p.net, null]));
    expect((await documents.getDocument(id))!.document.gross).toBe(30_000);
    // Gebucht wird die Differenz: 4210 (Miete) Soll 300,00 €, 1600 Haben 300,00 €
    await documents.bookDocument(actor, id);
    const salden = await sql<{ account: string; saldo: number }[]>`select l.account, sum(l.debit - l.credit)::int as saldo
      from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_id = ${id} and e.source_type = 'document' group by l.account order by l.account`;
    expect(salden.map((s) => [s.account, s.saldo])).toEqual([
      ["1600", -30_000],
      ["4210", 30_000],
    ]);
  }, 30_000);

  it("Position und Entnahme je Steuersatz ergeben eine Betragszeile (Abrechnung mit Fläche)", async () => {
    await firma();
    // Wie im gemeldeten Fall: dreizehn Positionen zu 0 %, je Position ein Privatanteil nach Fläche (hier 75 %)
    const positionen = Array.from({ length: 13 }, () => position(2_500, 0));
    const positions = positionen.flatMap((p, i) => [p, entnahme(7_500, 0, 2 * i + 1)]);
    const id = await speichern(positions, { aufwand: 130_000, zahlungen: [100_000], saldo: 30_000, kostensumme: 130_000, betrag: 30_000 });
    expect(await betragszeilen(id)).toEqual([{ taxRate: 0, net: 30_000, tax: 0 }]);
    // Positionen und Entnahmen stehen unverändert am Beleg
    expect(await aufstellung(id)).toEqual(positions.map((p) => [p.category, p.net, p.parentId ?? null]));
  }, 30_000);

  it("mehrere Positionen je Satz ergeben je Satz eine Betragszeile, zusammen die Differenz", async () => {
    await firma();
    // Aufwand 290,00 €: vier Positionen zu 19 %, zwei zu 7 %, drei zu 0 %; Zahlungen 278,90 €, Nachzahlung 11,10 €
    const positions = [
      ...Array.from({ length: 4 }, () => position(5_000, 1900)),
      ...Array.from({ length: 2 }, () => position(3_000, 700)),
      ...Array.from({ length: 3 }, () => position(1_000, 0)),
    ];
    const id = await speichern(positions, { aufwand: 29_000, zahlungen: [27_890], saldo: 1_110, kostensumme: 29_000, betrag: 1_110 });
    const zeilen = await betragszeilen(id);
    expect(zeilen.map((a) => a.taxRate)).toEqual([1900, 700, 0]);
    expect(zeilen.reduce((summe, a) => summe + a.net + a.tax, 0)).toBe(1_110);
    expect(await aufstellung(id)).toEqual(positions.map((p) => ["miete", p.net, null]));
  }, 30_000);

  it("Update ohne abrechnung (ältere Maske) lässt Merker und Differenz stehen", async () => {
    await firma();
    // Aufwand 346,80 € (240,00 € zu 7 %, 90,00 € zu 0 %), Zahlungen 380,00 €, Guthaben 33,20 €
    const positions = [position(24_000, 700), position(9_000, 0)];
    const marker = { aufwand: 34_680, zahlungen: [38_000], saldo: -3_320, kostensumme: 34_680, betrag: -3_320 };
    const id = await speichern(positions, marker);
    expect((await documents.getDocument(id))!.document.abrechnung).toEqual(marker);
    // Eine ältere Maske schickt das Feld nicht mit: Der Merker bleibt stehen, die Beträge bleiben die Differenz (#3080)
    const ohne = { ...eingabe(positions, marker) } as Record<string, unknown>;
    delete ohne.abrechnung;
    await documents.updateDocument(actor, id, ohne as unknown as Eingabe);
    const { document, amounts, positionen } = (await documents.getDocument(id))!;
    expect(document.abrechnung).toEqual(marker);
    expect(document.gross).toBe(-3_320);
    expect(amounts.reduce((summe, a) => summe + a.net + a.tax, 0)).toBe(-3_320);
    expect(positionen.map((p) => [p.category, p.net])).toEqual(positions.map((p) => ["miete", p.net]));
  }, 30_000);

  it("Abrechnung ohne Kostenpositionen speichert die Differenz aus den gespeicherten Beträgen", async () => {
    await firma();
    // Der Beleg nennt nur eine Kostensumme; die Auslesung hat die Differenz schon aufgeteilt gespeichert
    const marker = { aufwand: 34_680, zahlungen: [38_000], saldo: -3_320, kostensumme: 34_680, betrag: -3_320 };
    const id = await speichern([position(24_000, 700), position(9_000, 0)], marker);
    const vorher = await betragszeilen(id);
    // Die Maske schickt weder Positionen noch Beträge (Abrechnung ohne Kostenpositionen, #3080)
    await documents.updateDocument(actor, id, eingabe([], marker));
    const [zeilen] = await sql<{ anzahl: number }[]>`select count(*)::int as anzahl from document_splits where document_id = ${id}`;
    expect(zeilen?.anzahl).toBe(0);
    expect(await betragszeilen(id)).toEqual(vorher);
    expect((await documents.getDocument(id))!.document.gross).toBe(-3_320);
  }, 30_000);

  it("Abrechnung ohne Kostenpositionen und ohne Beträge bleibt als Entwurf speicherbar", async () => {
    await firma();
    seq++;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, seq % 256, Math.floor(seq / 256), 92]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `abrechnung-${seq}.jpg` });
    const marker = { aufwand: 34_680, zahlungen: [38_000], saldo: -3_320, kostensumme: 34_680, betrag: -3_320 };
    await documents.updateDocument(actor, id, eingabe([], marker));
    const { document } = (await documents.getDocument(id))!;
    expect(document.abrechnung).toEqual(marker);
  }, 30_000);

  it("ein falsches Vorzeichen des Betrags übersteht Speichern und Neuladen nicht (#3212)", async () => {
    await firma();
    // Aufwand 346,80 € (240,00 € zu 7 %, 90,00 € zu 0 %), Zahlungen 380,00 €, Guthaben 33,20 €. Die Maske schickt den
    // eingetragenen Betrag 33,20 € positiv (falsches Vorzeichen) samt Merker; ein Entwurf darf so gespeichert werden.
    const positions = [position(24_000, 700), position(9_000, 0)];
    const marker = { aufwand: 34_680, zahlungen: [38_000], saldo: -3_320, kostensumme: 34_680, betrag: -3_320 };
    const id = await speichern(positions, marker);
    const vorher = (await documents.getDocument(id))!;
    expect(documents.bookingIssues(vorher.document, vorher.amounts, today(), vorher.positionen)).toEqual([]);
    await documents.updateDocument(actor, id, eingabe(positions, { ...marker, betrag: 3_320 }));
    const geladen = (await documents.getDocument(id))!;
    // Der Merker trägt die Richtung weiter: nur der eingetragene Betrag ist positiv, der Saldo bleibt negativ
    expect(geladen.document.abrechnung).toEqual({ ...marker, betrag: 3_320 });
    expect(geladen.document.gross).toBe(3_320);
    // Der Server bucht das Guthaben nicht als Nachzahlung: Buchen hält am Betrag an
    expect(documents.bookingIssues(geladen.document, geladen.amounts, today(), geladen.positionen).join(" ")).toMatch(
      /Der Betrag ist 33,20\u00a0€, der Saldo laut Abrechnung -33,20\u00a0€\. Trag den Betrag ein, den der Beleg als Saldo nennt\./,
    );
  }, 30_000);
});
