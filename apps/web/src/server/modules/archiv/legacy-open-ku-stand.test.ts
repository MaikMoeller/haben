import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { kleinunternehmerGespeichertAm } from "../../db/test-protokoll.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today as heute } from "../../today.ts";

/*
 * Übernahme offener Eingangsbelege nach einem Wechsel zwischen Kleinunternehmer und Regelbesteuerung (#3124): Den
 * Vorsteuerabzug entscheidet der Stand an dem Tag, an dem die Leistung ausgeführt wurde, nicht der Eingang der Rechnung und
 * nicht der Tag der Übernahme (UStAE 15.1 Abs. 5 Satz 2 und 6, Abs. 6 Satz 1). Erwartet von Hand: ohne Abzug zählt die
 * Zahlung brutto in der Kategorie und nichts als gezahlte Vorsteuer (Anlage EÜR, Kz 185), mit Abzug netto plus Vorsteuer.
 * Jeder Test beginnt mit einem leeren Protokoll und dem dazugehörigen leeren Kleinunternehmer-Verlauf.
 */

function dkbCsv(rows: string[][]) {
  const header = `"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n`;
  const columns = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  return new TextEncoder().encode(`${header + columns + rows.map((r) => r.map((c) => `"${c}"`).join(";")).join("\n")}\n`);
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7]);

describe.skipIf(!testDatabaseUrl)("Übernahme offener Belege: Kleinunternehmer am Tag der Leistung (Postgres, #3124)", { timeout: 60_000 }, () => {
  let legacy: typeof import("./legacy-open.ts");
  let bank: typeof import("../bank/index.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  let abgleich: typeof import("../auswertungen/abgleich.ts");
  let storage: typeof import("../../storage.ts");
  let einrichtung: typeof import("../auswertungen/einrichtung.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    legacy = await import("./legacy-open.ts");
    bank = await import("../bank/index.ts");
    reports = await import("../auswertungen/reports.ts");
    abgleich = await import("../auswertungen/abgleich.ts");
    storage = await import("../../storage.ts");
    einrichtung = await import("../auswertungen/einrichtung.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate write_offs, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, document_amounts, documents,
      invoice_lines, invoices, lexoffice_voucher_files, lexoffice_vouchers, lexoffice_imports, contact_versions, contacts, einrichtung, vat_frequencies, company, seals,
      audit_log, audit_chain cascade`;
    await sql`insert into lexoffice_imports (status, progress) values ('fertig', ${JSON.stringify({ phase: "fertig" })}::jsonb)`;
  });

  /** Firma, deren Firmendaten gespeichert sind: Ihr Stand gilt auch vor dem ersten Wechsel */
  async function firma(kontenrahmen: string, versteuerung: string, kleinunternehmer: boolean) {
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
        kleinunternehmer, firmendaten_gespeichert_at)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, ${kleinunternehmer}, now())`;
  }

  /** Bis 31.12.2025 Kleinunternehmer, heute umgestellt mit „Regelbesteuerung ab 01.01.2026“ (#2772) */
  async function regelbesteuerungAb2026(kontenrahmen: string, versteuerung: string) {
    await firma(kontenrahmen, versteuerung, true);
    await sql`update company set kleinunternehmer = false, regelbesteuerung_ab = '2026-01-01'`;
  }

  /**
   * Bis 31.12.2025 regelbesteuert, der Haken für 2026 erst am 10. Januar gespeichert; er gilt ab dem 1. (§ 19 Abs. 1 Satz 1
   * UStG). Protokoll und Verlauf gemeinsam zurückdatieren
   */
  async function kleinunternehmerAb2026(kontenrahmen: string, versteuerung: string) {
    await firma(kontenrahmen, versteuerung, false);
    await kleinunternehmerGespeichertAm(sql, "2026-01-10");
  }

  async function beleg(values: {
    source?: "lexoffice" | "wiso";
    type?: "purchaseinvoice" | "purchasecreditnote";
    number: string;
    date: string;
    serviceFrom?: string;
    serviceTo?: string;
    taxes?: { rate: number; net: number; tax: number }[];
  }) {
    const taxes = values.taxes ?? [{ rate: 1900, net: 10_000, tax: 1_900 }];
    const net = taxes.reduce((s, t) => s + t.net, 0);
    const tax = taxes.reduce((s, t) => s + t.tax, 0);
    const [row] = await sql`insert into lexoffice_vouchers (source, lexoffice_id, import_id, type, direction, number, date, due_date, service_from,
        service_to, status, contact_name, net, tax, gross, taxes, categories, payment, raw)
      values (${values.source ?? "lexoffice"}, ${crypto.randomUUID()}, (select id from lexoffice_imports limit 1), ${values.type ?? "purchaseinvoice"}, 'ausgabe',
        ${values.number}, ${values.date}, ${values.date}, ${values.serviceFrom ?? null}, ${values.serviceTo ?? values.serviceFrom ?? null}, 'open',
        'Bürobedarf Schmidt KG', ${net}, ${tax}, ${net + tax}, ${JSON.stringify(taxes)}::jsonb,
        ${JSON.stringify(taxes.map((t) => ({ categoryId: "x", name: "Bürobedarf", ...t })))}::jsonb,
        ${JSON.stringify({ status: "openRevenue", openAmount: net + tax, paidDate: null, items: [] })}::jsonb,
        ${JSON.stringify({ address: { name: "Bürobedarf Schmidt KG" } })}::jsonb)
      returning id`;
    const sha = await storage.storeFile(new Uint8Array([...JPEG, ...new TextEncoder().encode(values.number)]));
    await sql`insert into lexoffice_voucher_files (voucher_id, role, filename, mime_type, sha256, size)
      values (${row!.id}, 'anhang', ${`${values.number}.jpg`}, 'image/jpeg', ${sha}, 10)`;
    expect(await legacy.takeOverAll(actor)).toEqual([{ number: values.number }]);
    const [doc] = await sql`select id from documents where lexoffice_voucher_id = ${row!.id}`;
    return doc!.id as string;
  }

  /** Bezahlt in Haben: Lastschrift über den vollen Betrag, im Bankabgleich dem Beleg zugeordnet */
  async function bezahlt(documentId: string, datum: string) {
    await bank.importStatement(
      actor,
      {
        bytes: dkbCsv([
          [datum, datum, "Gebucht", "Testfirma", "Bürobedarf Schmidt KG", `Zahlung ${datum}`, "Ausgang", "DE02100100100006820101", "-119,00", "", "", ""],
        ]),
        filename: `${datum}.csv`,
      },
      null,
    );
    const [tx] = await sql`select id from bank_transactions order by created_at desc limit 1`;
    await bank.allocate(actor, { kind: "document", transactionId: tx!.id, documentId, amount: -11_900 });
  }

  /** Gezahlte Vorsteuer und Bürobedarf in der EÜR 2026, Anteil und Schalter am Beleg; der Abgleich ohne Abweichung */
  async function ergebnis(documentId: string) {
    const zeilen = await reports.euerForYear(2026);
    const zeile = (key: string) => [...zeilen.einnahmen, ...zeilen.ausgaben].find((l) => l.key === key)?.amount ?? 0;
    const e = await abgleich.euerAbgleich(2026);
    expect(e.hinweise).toEqual([]);
    expect(abgleich.abweichungen(e.zeilen)).toEqual([]);
    expect(abgleich.abweichungen((await abgleich.abgleichJahr(2026, heute())).zeilen)).toEqual([]);
    const [doc] = await sql`select d.vorsteuer_abzug as abzug,
        coalesce(a.vorsteuer_anteil, d.vorsteuer_anteil, case when d.vorsteuer_abzug then 10000 else 0 end) as anteil
      from documents d join document_amounts a on a.document_id = d.id where d.id = ${documentId}`;
    return { vorsteuer: zeile("vorsteuer"), buero: zeile("ausgabe:buero"), gewinn: zeilen.gewinn, ...doc };
  }

  const NACHTRAGEN =
    "Aus Lexware Office übernommen; die Vorsteuer ist dort nicht angemeldet (Kleinunternehmer am Belegdatum), trage sie für die Zeit nach, in der du Leistung und Rechnung beide hattest, bei Zahlung nach dem Wechsel, aber vor der Leistung, für die Zeit der Zahlung.";
  // Die Minderung im Zeitraum der Gutschrift (§ 17 Abs. 1 Satz 7 UStG), aber nicht vor dem Abzug, also frühestens im Zeitraum der Leistung
  const GUTSCHRIFT_NACHTRAGEN =
    "Gutschrift aus Lexware Office übernommen; die Minderung der Vorsteuer ist dort nicht angemeldet (Kleinunternehmer am Belegdatum), trage sie für die Zeit der Gutschrift nach, bei einer Leistung danach für die Zeit der Leistung.";
  const BERICHTIGEN =
    "Aus Lexware Office übernommen; die Vorsteuer ist dort angemeldet (Regelbesteuerung am Belegdatum), am Tag der Leistung warst du aber Kleinunternehmer: nimm sie mit einer berichtigten Voranmeldung zurück.";

  const OHNE_ABZUG = { vorsteuer: 0, buero: 11_900, gewinn: -11_900, abzug: false, anteil: 0 };
  const VOLLER_ABZUG = { vorsteuer: 1_900, buero: 10_000, gewinn: -11_900, abzug: true, anteil: 10_000 };

  describe.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)("%s, %s", (kontenrahmen, versteuerung) => {
    it("Regelbesteuerung ab 1.1., Beleg aus dem Dezember davor: brutto in der Kategorie, keine gezahlte Vorsteuer", async () => {
      await regelbesteuerungAb2026(kontenrahmen, versteuerung);
      const id = await beleg({ number: "D-1", date: "2025-12-10" });
      await bezahlt(id, "20.01.26");
      expect(await ergebnis(id)).toEqual(OHNE_ABZUG);
    });

    // Wer erst nach dem Wechsel einrichtet, gibt den Tag dort an (#2772), auch mit dem Umzug
    it("Regelbesteuerung ab 1.1. aus den Fragen zur Einrichtung, Beleg aus dem Dezember davor: kein Abzug", async () => {
      await firma(kontenrahmen, versteuerung, false);
      await einrichtung.einrichtungSpeichern(
        actor,
        {
          selbstaendig: "freiberufler",
          kleinunternehmer: false,
          regelbesteuerungAb: "2026-01-01",
          versteuerung,
          voranmeldung: "monatlich",
          ohneVorsteuerabzug: false,
          kontenrahmen,
          bereiche: {},
        },
        heute(),
      );
      const id = await beleg({ number: "E-1", date: "2025-12-10" });
      await bezahlt(id, "20.01.26");
      expect(await ergebnis(id)).toEqual(OHNE_ABZUG);
    });

    it("Beleg nach dem Wechsel: voller Abzug", async () => {
      await regelbesteuerungAb2026(kontenrahmen, versteuerung);
      const id = await beleg({ number: "S-1", date: "2026-09-25" });
      await bezahlt(id, "30.09.26");
      expect(await ergebnis(id)).toEqual(VOLLER_ABZUG);
    });

    it("Rechnung nach dem Wechsel, Leistung im Dezember davor: zählt der Tag der Leistung", async () => {
      await regelbesteuerungAb2026(kontenrahmen, versteuerung);
      const id = await beleg({ number: "J-1", date: "2026-01-15", serviceFrom: "2025-12-01", serviceTo: "2025-12-31" });
      await bezahlt(id, "30.01.26");
      expect(await ergebnis(id)).toEqual(OHNE_ABZUG);
      // Das alte Programm hat sie nach dem Belegdatum als Regelbesteuerter angemeldet
      const [doc] = await sql`select note from documents where id = ${id}`;
      expect(doc!.note).toBe(BERICHTIGEN);
    });

    // Eine sonstige Leistung über einen Zeitraum ist mit seinem Ende ausgeführt (UStAE 13.1 Abs. 3 Satz 2)
    it("Leistungszeitraum über den Wechsel zur Regelbesteuerung, Beleg davor: zählt das Ende, voller Abzug", async () => {
      await regelbesteuerungAb2026(kontenrahmen, versteuerung);
      const id = await beleg({ number: "Z-1", date: "2025-12-01", serviceFrom: "2025-12-01", serviceTo: "2026-01-31" });
      await bezahlt(id, "20.01.26");
      expect(await ergebnis(id)).toEqual(VOLLER_ABZUG);
    });

    it("Leistungszeitraum über den Wechsel zum Kleinunternehmer, Beleg davor: zählt das Ende, kein Abzug", async () => {
      await kleinunternehmerAb2026(kontenrahmen, versteuerung);
      const id = await beleg({ number: "Z-2", date: "2025-12-15", serviceFrom: "2025-12-01", serviceTo: "2026-01-31" });
      await bezahlt(id, "20.02.26");
      expect(await ergebnis(id)).toEqual(OHNE_ABZUG);
    });

    it("Wechsel zum Kleinunternehmer, Beleg aus der Regelbesteuerung davor: voller Abzug", async () => {
      await kleinunternehmerAb2026(kontenrahmen, versteuerung);
      const id = await beleg({ number: "R-1", date: "2025-12-10" });
      await bezahlt(id, "20.01.26");
      expect(await ergebnis(id)).toEqual(VOLLER_ABZUG);
    });

    it("Wechsel zum Kleinunternehmer, Beleg zwischen dem 1. Januar und dem Tag des Speicherns: kein Abzug", async () => {
      await kleinunternehmerAb2026(kontenrahmen, versteuerung);
      const id = await beleg({ number: "R-2", date: "2026-01-05" });
      await bezahlt(id, "20.01.26");
      expect(await ergebnis(id)).toEqual(OHNE_ABZUG);
      const [doc] = await sql`select note from documents where id = ${id}`;
      expect(doc!.note).toBe("Aus Lexware Office übernommen.");
    });
  });

  // Das alte Programm hat die Vorsteuer nach dem Belegdatum behandelt, als Kleinunternehmer also nicht angemeldet
  it("Vorauszahlungsrechnung vor dem Wechsel, Leistung danach: voller Abzug, die Notiz nennt die fehlende Anmeldung", async () => {
    await regelbesteuerungAb2026("SKR03", "ist");
    const id = await beleg({ number: "V-1", date: "2025-12-15", serviceFrom: "2026-01-10" });
    await bezahlt(id, "20.01.26");
    expect(await ergebnis(id)).toEqual(VOLLER_ABZUG);
    const [doc] = await sql`select note from documents where id = ${id}`;
    expect(doc!.note).toBe(NACHTRAGEN);
  });

  // Umgekehrt hat das alte Programm als Regelbesteuerter die Vorsteuer angemeldet, die dem Kleinunternehmer nicht zusteht
  it("Rechnung vor dem Wechsel zum Kleinunternehmer, Leistung danach: kein Abzug, die Notiz nennt die zu berichtigende Anmeldung", async () => {
    await kleinunternehmerAb2026("SKR03", "ist");
    const id = await beleg({ number: "K-1", date: "2025-12-15", serviceFrom: "2026-01-10" });
    await bezahlt(id, "20.02.26");
    expect(await ergebnis(id)).toEqual(OHNE_ABZUG);
    const [doc] = await sql`select note from documents where id = ${id}`;
    expect(doc!.note).toBe(BERICHTIGEN);
  });

  // Leistung vor dem Wechsel zum Kleinunternehmer, Rechnung danach: abziehbar (UStAE 15.1 Abs. 6 Satz 1), aber erst, wenn auch die
  // Rechnung vorliegt (15.2 Abs. 2 Satz 6), also nicht im Monat der Leistung
  it("Leistung vor dem Wechsel zum Kleinunternehmer, Rechnung danach: voller Abzug, die Notiz nennt die Zeit mit Leistung und Rechnung", async () => {
    await kleinunternehmerAb2026("SKR03", "ist");
    const id = await beleg({ number: "N-1", date: "2026-01-15", serviceFrom: "2025-12-20" });
    await bezahlt(id, "20.02.26");
    expect(await ergebnis(id)).toEqual(VOLLER_ABZUG);
    const [doc] = await sql`select note from documents where id = ${id}`;
    expect(doc!.note).toBe(NACHTRAGEN);
  });

  // Die Minderung durch eine Gutschrift gehört in den Monat der Gutschrift (§ 17 Abs. 1 Satz 7 UStG, UStAE 19.7 Abs. 8 Satz 2)
  it("Gutschrift nach dem Wechsel zum Kleinunternehmer für eine Leistung davor: die Notiz nennt die Zeit der Gutschrift", async () => {
    await kleinunternehmerAb2026("SKR03", "ist");
    const id = await beleg({
      type: "purchasecreditnote",
      number: "GS-1",
      date: "2026-01-20",
      serviceFrom: "2025-12-20",
      taxes: [{ rate: 1900, net: -5_000, tax: -950 }],
    });
    const [doc] = await sql`select note from documents where id = ${id}`;
    expect(doc!.note).toBe(GUTSCHRIFT_NACHTRAGEN);
  });

  // Als Kleinunternehmer gab es im Monat der Gutschrift keine Vorsteuer, die sie mindern könnte (§ 17 Abs. 1 Satz 2 UStG)
  it("Gutschrift vor dem Wechsel zur Regelbesteuerung für eine Leistung danach: die Notiz nennt die Zeit der Leistung", async () => {
    await regelbesteuerungAb2026("SKR03", "ist");
    const id = await beleg({
      type: "purchasecreditnote",
      number: "GS-2",
      date: "2025-12-15",
      serviceFrom: "2026-01-01",
      serviceTo: "2026-01-31",
      taxes: [{ rate: 1900, net: -5_000, tax: -950 }],
    });
    const [doc] = await sql`select note from documents where id = ${id}`;
    expect(doc!.note).toBe(GUTSCHRIFT_NACHTRAGEN);
  });

  it("Rechnung mit 0 % vor dem Wechsel zum Kleinunternehmer, Leistung danach: die Notiz verlangt nichts", async () => {
    await kleinunternehmerAb2026("SKR03", "ist");
    const id = await beleg({ number: "K-0", date: "2025-12-15", serviceFrom: "2026-01-10", taxes: [{ rate: 0, net: 10_000, tax: 0 }] });
    const [doc] = await sql`select note from documents where id = ${id}`;
    expect(doc!.note).toBe("Aus Lexware Office übernommen.");
  });

  // Ohne ausgewiesene Steuer (0 %, etwa eine Versicherung) gibt es nichts nachzutragen (§ 15 Abs. 1 Satz 1 Nr. 1 UStG)
  it("Rechnung mit 0 % als Kleinunternehmer, Leistung nach dem Wechsel: die Notiz verlangt nichts", async () => {
    await regelbesteuerungAb2026("SKR03", "ist");
    const id = await beleg({
      number: "VERS-1",
      date: "2025-12-15",
      serviceFrom: "2026-01-01",
      serviceTo: "2026-12-31",
      taxes: [{ rate: 0, net: 48_000, tax: 0 }],
    });
    const [doc] = await sql`select note from documents where id = ${id}`;
    expect(doc!.note).toBe("Aus Lexware Office übernommen.");
  });

  // Frühere WISO-Importe setzten das Zahlungsdatum als Leistung (#565); dort zählt das Belegdatum
  it.each([
    ["lexoffice", OHNE_ABZUG],
    ["wiso", VOLLER_ABZUG],
  ] as const)("Rechnung nach dem Wechsel, Leistung davor laut %s", async (source, erwartet) => {
    await regelbesteuerungAb2026("SKR03", "ist");
    const id = await beleg({ source, number: "L-1", date: "2026-01-15", serviceFrom: "2025-12-20" });
    await bezahlt(id, "30.01.26");
    expect(await ergebnis(id)).toEqual(erwartet);
  });
});
