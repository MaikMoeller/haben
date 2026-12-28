import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Rolle } from "../../lib/rollen.ts";
import type { CommandPaletteResult } from "./search-query.ts";
import { setupTestDb, testDatabaseUrl } from "../test-db.ts";

/*
 * Schnellsuche mit den Mengen aus #617 und der Textebene von 20.000 Belegen und 1.000 Fremdrechnungen.
 * Ziel: p95 unter 100 ms (docs/adr/suche-postgres.md, docs/adr/suche-pdf-text.md). Damit das Ergebnis nicht am Tempo des
 * Runners hängt (#4071), zählt das p95 als Vielfaches einer Bezugsabfrage aus demselben Lauf. Nur mit HABEN_SUCHMESSUNG=1.
 */

const LAEUFE = 40;
const AUFWAERMEN = 3;
/** p95 je Eingabe höchstens so viele Male das p50 der Bezugsabfrage: 100 ms, wo die Bezugsabfrage rund 19 ms braucht */
const HOECHSTENS_BEZUG = 5;
/** Genau der gesuchte Betrag „1.190,00“ in Cent; steht in je 1 % der Rechnungen und Belege, 1 ‰ der Umsätze und Buchungen */
const BETRAG = 119_000;

/** Wörter für Positionen und Texte; jedes steckt in vielen Zeilen, damit auch häufige Begriffe gemessen werden */
const WORTE = [
  "Wartung Heizung",
  "Beratung",
  "Montage Lüftung",
  "Reparatur",
  "Objekt Nordflügel",
  "Objekt Süd",
  "Treppenhaus streichen",
  "Fahrtkosten",
  "Material",
  "Entsorgung",
];

/** Häufige Wörter eines Belegs für die Textebene der PDFs (#2160); dazwischen seltene wie Namen und Nummern */
const BELEGWORTE = [
  "Rechnung",
  "Datum",
  "Betrag",
  "MwSt",
  "GmbH",
  "Straße",
  "Summe",
  "Netto",
  "Brutto",
  "Menge",
  "Artikel",
  "Preis",
  "Kunde",
  "Lieferung",
  "Zahlung",
  "Bankverbindung",
  "IBAN",
  "Steuernummer",
  "Telefon",
  "Seite",
  "Position",
  "Einheit",
  "Stück",
  "Gesamt",
  "Rabatt",
  "Versand",
  "Leistung",
  "Zeitraum",
  "Bestellung",
  "Auftrag",
  "vielen",
  "Dank",
  "für",
  "Ihren",
  "Einkauf",
  "bitte",
  "überweisen",
  "innerhalb",
  "Tagen",
  "ohne",
  "Abzug",
  "Umsatzsteuer",
  "enthalten",
  "Filiale",
  "Berlin",
  "Ware",
  "bleibt",
  "Eigentum",
];

/** Eingaben wie in #1038: seltener und häufiger Text, Text in Positionen, Ziffern, Betrag, Datum, kein Treffer */
const EINGABEN: { eingabe: string; art: string; rolle: Rolle; gruppen: (keyof CommandPaletteResult)[] }[] = [
  { eingabe: "Bergblick 42", art: "seltener Text", rolle: "inhaber", gruppen: ["contacts"] },
  { eingabe: "Gegenseite 42", art: "häufiger Text", rolle: "inhaber", gruppen: ["bankTransactions"] },
  { eingabe: "Objekt Nord", art: "Text in Positionen", rolle: "inhaber", gruppen: ["invoices", "quotes", "documents"] },
  { eingabe: "Treppenhaus streichen", art: "langer Text in Positionen", rolle: "inhaber", gruppen: ["invoices", "quotes", "documents"] },
  { eingabe: "4930", art: "Ziffern", rolle: "inhaber", gruppen: ["bookings"] },
  { eingabe: "1.190,00", art: "Betrag", rolle: "inhaber", gruppen: ["invoices", "documents", "bankTransactions", "bookings"] },
  { eingabe: "14.11.2024", art: "Datum", rolle: "inhaber", gruppen: ["invoices", "documents", "bankTransactions", "bookings"] },
  { eingabe: "Hausmeisterdienst Lindenhof", art: "seltener Text nur im PDF", rolle: "inhaber", gruppen: ["documents"] },
  { eingabe: "Ostflu Inspek", art: "Wortanfänge nur im Fremdrechnungs-PDF", rolle: "steuerberatung", gruppen: ["invoices"] },
  { eingabe: "Rechnung", art: "Wort in zwei von drei PDFs", rolle: "inhaber", gruppen: ["documents"] },
  { eingabe: "xyzxyz", art: "kein Treffer", rolle: "inhaber", gruppen: [] },
  { eingabe: "Objekt Nord", art: "Text in Positionen", rolle: "steuerberatung", gruppen: ["invoices", "documents"] },
];

async function mengenAus617(sql: postgres.Sql) {
  await sql`insert into company (id, name) values (1, 'Testfirma') on conflict (id) do update set name = 'Testfirma'`;
  await sql.begin(async (tx) => {
    await tx`insert into contacts (id, name, kundennummer)
      select md5('k' || i)::uuid, case when i % 50 = 0 then 'Bergblick ' || i else 'Kunde ' || i end, 'K-' || i from generate_series(1, 5000) i`;
    await tx`insert into invoices (id, status, issue_date, contact_id, buyer, seller, format, payment_term_days, due_date, intro, note, gross)
      select md5('inv' || i)::uuid, 'draft', date '2020-01-01' + (i % 2000), md5('k' || (1 + i % 5000))::uuid, jsonb_build_object('name', 'Kunde ' || (1 + i % 5000)),
        '{}'::jsonb, 'zugferd', 14, date '2020-01-15' + (i % 2000),
        'Wir berechnen für ' || (${WORTE}::text[])[1 + i % 10] || ' wie vereinbart.', 'Zahlbar innerhalb 14 Tagen. ' || md5(i::text), case when i % 100 = 0 then ${BETRAG} else (i * 37) % 500000 end
      from generate_series(1, 10000) i`;
    await tx`insert into invoice_lines (invoice_id, position, description, detail, item_number, quantity, unit, unit_price, tax_rate, net)
      select md5('inv' || i)::uuid, p, (${WORTE}::text[])[1 + (i + p) % 10] || ' ' || (i % 97), 'Ausführung laut Auftrag ' || md5(p::text || i), 'ART-' || ((i * p) % 3000),
        1000, 'Std.', 10000, 1900, 10000
      from generate_series(1, 10000) i, generate_series(1, 3) p`;
    // Jede zehnte Rechnung aus einem Fremdsystem, jede zweite festgeschrieben und damit für die Steuerberatung sichtbar.
    await tx`update invoices set external_source = 'fremdsystem', external_id = 'RE-' || substr(id::text, 1, 8) || '-' || substr(id::text, 25)
      where id in (select md5('inv' || i)::uuid from generate_series(10, 10000, 10) i)`;
    await tx`update invoices set status = 'final', number = 'RE-' || substr(id::text, 1, 8) || '-' || substr(id::text, 25), locked_at = now()
      where id in (select md5('inv' || i)::uuid from generate_series(2, 10000, 2) i)`;
    await tx`insert into file_texts (invoice_id, source, text)
      select id, 'pdf-textebene', 'Rechnung ' || number || ' Inspektion ' || case when number like 'RE-a%' then 'Ostflügel' else 'Haupthaus' end
      from invoices where external_source = 'fremdsystem'`;
    await tx`insert into quotes (id, status, issue_date, valid_until, contact_id, buyer, seller, intro, note, gross)
      select md5('q' || i)::uuid, 'draft', date '2020-01-01' + (i % 2000), date '2020-02-01' + (i % 2000), md5('k' || (1 + i % 5000))::uuid,
        jsonb_build_object('name', 'Kunde ' || (1 + i % 5000)), '{}'::jsonb, 'Gern bieten wir an: ' || (${WORTE}::text[])[1 + i % 10], '', (i * 41) % 500000
      from generate_series(1, 2000) i`;
    await tx`insert into quote_lines (quote_id, position, description, quantity, unit, unit_price, tax_rate, net)
      select md5('q' || i)::uuid, p, (${WORTE}::text[])[1 + (i + p) % 10], 1000, 'Std.', 10000, 1900, 10000 from generate_series(1, 2000) i, generate_series(1, 3) p`;
    await tx`insert into documents (id, supplier_name, invoice_number, filename, mime_type, size, sha256, document_date, gross, note)
      select md5('doc' || i)::uuid, 'Lieferant ' || (i % 800), 'LR-' || i, 'beleg-' || i || '.pdf', 'application/pdf', 1, md5(i::text), date '2020-01-01' + (i % 2000),
        case when i % 100 = 0 then ${BETRAG} else (i * 13) % 300000 end, case when i % 5 = 0 then 'Für ' || (${WORTE}::text[])[1 + i % 10] else '' end
      from generate_series(1, 20000) i`;
    await tx`insert into document_splits (document_id, position, description, tax_rate, net, tax)
      select md5('doc' || i)::uuid, p, (${WORTE}::text[])[1 + (i * p) % 10] || ' ' || md5(i::text), 1900, 100, 19 from generate_series(1, 20000) i, generate_series(1, 2) p`;
    // Textebene jedes Belegs: rund 450 Wörter (gut 3 KB), jedes dritte selten; ein Wort aus WORTE in jedem zehnten, ein
    // seltener Name in jedem zweihundertsten
    await tx`insert into file_texts (document_id, source, text)
      select md5('doc' || i)::uuid, 'pdf-textebene',
        string_agg(case when w % 3 = 0 then substr(md5(i || '-' || w), 1, 8) else (${BELEGWORTE}::text[])[1 + (i * 7 + w * 13) % ${BELEGWORTE.length}] end, ' ' order by w)
        || case when i % 10 = 0 then ' ' || (${WORTE}::text[])[1 + (i / 10) % 10] else '' end
        || case when i % 200 = 0 then ' Hausmeisterdienst Lindenhof' else '' end
      from generate_series(1, 20000) i, generate_series(1, 450) w group by i`;
    const [konto] = await tx`insert into bank_accounts (name, iban, purpose) values ('Konto', 'DE89370400440532013000', 'geschaeft') returning id`;
    const [abruf] = await tx`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto!.id}, 'messung.csv', 'sha-messung', 'csv', 100000, 0) returning id`;
    await tx`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, counterparty_iban, purpose, dedup_hash)
      select ${konto!.id}, ${abruf!.id}, date '2020-01-01' + (i % 2000), case when i % 1000 = 0 then ${BETRAG} else i - 50000 end, 'Gegenseite ' || (i % 5000),
        'DE' || lpad(i::text, 20, '0'), 'Verwendung ' || md5(i::text), 'messung-' || i
      from generate_series(1, 100000) i`;
    await tx`insert into journal_entries (id, date, description, source_type, source_id, kontenrahmen)
      select md5('je' || i)::uuid, date '2020-01-01' + (i % 2000), 'Buchung ' || md5(i::text), 'manuell', gen_random_uuid(), 'SKR03'
      from generate_series(1, 100000) i`;
    await tx`insert into journal_lines (entry_id, account, debit, credit)
      select md5('je' || i)::uuid, a.account, case when a.debit = 0 then 0 when i % 1000 = 0 then ${BETRAG} else a.debit + i end,
        case when a.credit = 0 then 0 when i % 1000 = 0 then ${BETRAG} else a.credit + i end
      from generate_series(1, 100000) i, (values ('4930', 5000, 0), ('1200', 0, 5000)) a(account, debit, credit)`;
    await tx`update journal_entries set locked_at = now() where locked_at is null`;
  });
  const tabellen = [
    "contacts",
    "invoices",
    "invoice_lines",
    "quotes",
    "quote_lines",
    "documents",
    "document_splits",
    "file_texts",
    "bank_transactions",
    "journal_entries",
    "journal_lines",
  ];
  for (const tabelle of tabellen) await sql.unsafe(`vacuum analyze ${tabelle}`);
}

const perzentil = (zeiten: number[], p: number) => [...zeiten].sort((a, b) => a - b)[Math.ceil((p / 100) * zeiten.length) - 1]!;
const ms = (wert: number) => wert.toFixed(1).replace(".", ",");

/** Zeiten von `LAEUFE` Aufrufen je Nutzer, nach dem Aufwärmen */
async function messen(aufruf: () => Promise<unknown>, nutzer: number): Promise<number[]> {
  for (let i = 0; i < AUFWAERMEN; i++) await aufruf();
  const lauf = async () => {
    const zeiten: number[] = [];
    for (let i = 0; i < LAEUFE; i++) {
      const start = performance.now();
      await aufruf();
      zeiten.push(performance.now() - start);
    }
    return zeiten;
  };
  return (await Promise.all(Array.from({ length: nutzer }, lauf))).flat();
}

/**
 * Bezugsabfrage: feste Rechenarbeit ohne Tabellen und ohne Code der App, vier gleichzeitig wie die Abfragen einer
 * Eingabe. Sie misst nur, wie schnell die Maschine gerade ist; wer sie ändert, muss `HOECHSTENS_BEZUG` neu bestimmen.
 */
const bezugsabfrage = (sql: postgres.Sql) => () =>
  Promise.all(Array.from({ length: 4 }, () => sql`select count(*) from generate_series(1, 20000) i where md5(i::text) like '%abcdef%'`));

describe.skipIf(!testDatabaseUrl || process.env.HABEN_SUCHMESSUNG !== "1")("Messung der Schnellsuche mit den Mengen aus #617 (#1051)", () => {
  let sql: postgres.Sql;

  beforeAll(async () => {
    sql = await setupTestDb();
    await mengenAus617(sql);
  }, 600_000);

  afterAll(async () => {
    await sql?.end();
  });

  it(`bleibt allein und mit zwei gleichzeitigen Nutzern unter p95 ${HOECHSTENS_BEZUG} × Bezugsabfrage`, async () => {
    const { runCommandPaletteSearch } = await import("./search-query.ts");
    // Gemessen wird nur, was auch trifft: Eine Gruppe ohne Treffer wäre schneller als im Betrieb (#1051, Review)
    const ohneTreffer: string[] = [];
    for (const { eingabe, rolle, gruppen } of EINGABEN) {
      const ergebnis = await runCommandPaletteSearch(eingabe, rolle);
      for (const gruppe of gruppen) if (ergebnis[gruppe].hits.length === 0) ohneTreffer.push(`${eingabe} (${rolle}): ${gruppe}`);
      if (gruppen.length === 0) expect(Object.values(ergebnis).flatMap((g) => g.hits)).toEqual([]);
    }
    expect(ohneTreffer).toEqual([]);
    const zeilen: string[] = [];
    const ueberZiel: string[] = [];
    for (const { eingabe, art, rolle } of EINGABEN) {
      const name = `„${eingabe}“ | ${art}${rolle === "steuerberatung" ? ", Steuerberatung" : ""}`;
      const werte: string[] = [];
      for (const nutzer of [1, 2]) {
        // Vor der Suche statt verschachtelt: Eine schwere Suche soll den Bezug nicht mitbremsen
        const bezug = perzentil(await messen(bezugsabfrage(sql), nutzer), 50);
        const suche = await messen(() => runCommandPaletteSearch(eingabe, rolle), nutzer);
        const p95 = perzentil(suche, 95);
        werte.push(ms(perzentil(suche, 50)), ms(p95), ms(bezug), ms(p95 / bezug));
        if (p95 >= HOECHSTENS_BEZUG * bezug) ueberZiel.push(`${eingabe} (${rolle}, ${nutzer} Nutzer): ${ms(p95 / bezug)} × Bezug`);
      }
      zeilen.push(`| ${name} | ${werte.join(" | ")} |`);
    }
    console.log(
      [
        `Je Eingabe ${LAEUFE} Läufe nach ${AUFWAERMEN} zum Aufwärmen, Zeiten in ms, Grenze p95 < ${HOECHSTENS_BEZUG} × Bezug:`,
        "",
        "| Eingabe | Art | allein p50 | allein p95 | allein Bezug | allein × | zwei Nutzer p50 | zwei Nutzer p95 | zwei Nutzer Bezug | zwei Nutzer × |",
        "| --- | --- |" + " ---: |".repeat(8),
        ...zeilen,
      ].join("\n"),
    );
    expect(ueberZiel).toEqual([]);
  }, 900_000);
});
