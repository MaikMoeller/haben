import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Offene Bankumsätze mit Vorschlag für den KI-Assistenten (#3886, Stufe 1): Status und Vorschlag sind dieselben wie in der
 * Umsatzliste unter Bank, ein Umsatz ohne Vorschlag ist als solcher zu erkennen.
 */

const KUNDE_IBAN = "DE02100100100006820101";

type Zeile = [date: string, name: string, purpose: string, amount: string];

function dkbCsv(rows: Zeile[]) {
  const kopf = `"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n`;
  const spalten = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  const zeilen = rows.map(([date, name, purpose, amount]) => {
    const ausgang = amount.startsWith("-");
    const felder = [date, date, "Gebucht", ausgang ? "Testfirma" : name, ausgang ? name : "Testfirma", purpose, ausgang ? "Ausgang" : "Eingang"];
    return [...felder, name.startsWith("Nordwerk") ? KUNDE_IBAN : "", amount, "", "", ""].map((c) => `"${c}"`).join(";");
  });
  return { bytes: new TextEncoder().encode(`\uFEFF${kopf}${spalten}${zeilen.join("\n")}\n`), filename: "auszug.csv" };
}

interface Umsatz {
  id: string;
  betrag: number;
  offen: number;
  verwendungszweck: string;
  status: string;
  vorschlag: { text: string | null; partei: string | null; bestaetigbar: boolean } | null;
  link: string;
}

describe.skipIf(!testDatabaseUrl)("KI-Assistent: Bankumsätze mit Vorschlag (Postgres, #3886)", () => {
  let tools: typeof import("./tools.ts");
  let bank: typeof import("../bank/index.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    tools = await import("./tools.ts");
    bank = await import("../bank/index.ts");
    rechnungen = await import("../rechnungen/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  const idVon = async (purpose: string) => (await sql<{ id: string }[]>`select id from bank_transactions where purpose = ${purpose}`)[0]!.id;

  async function werkzeug(args = {}): Promise<{ konto: string; kontoId: string; umsaetze: Umsatz[] }[]> {
    const tool = tools.MCP_TOOLS.find((t) => t.name === "bankumsaetze_ohne_zuordnung")!;
    return (await tool.run({ limit: 50, offset: 0, ...args }, tools.todayContext())) as never;
  }

  /** Was die Umsatzliste unter Bank zeigt */
  async function umsatzliste() {
    const konten = await bank.listAccounts();
    const rows = await bank.listTransactions(
      konten.map((k) => k.id),
      "offen",
      "",
    );
    const { mitHinweisen } = await import("../bank/umsatzauswahl.ts");
    return mitHinweisen(rows, await bank.openItems(), await bank.ownAccounts(), konten);
  }

  async function mitRechnung(kontenrahmen: string, versteuerung: string): Promise<string> {
    await leeren(sql)`truncate allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, contact_versions, contacts, documents, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen, payment_term_days,
                                   rechtsform, kleinunternehmer)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, 14, 'einzelunternehmen', false)`;
    const kunde = await stammdaten.createContact(actor, {
      kundennummer: "",
      name: "Nordwerk Software GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "buchhaltung@nordwerk.example",
      ustId: "",
      iban: KUNDE_IBAN,
      leitwegId: "",
      defaultFormat: null,
    });
    const entwurf = await rechnungen.createDraft(actor, {
      ...(await rechnungen.newDraftDefaults("2026-09-25")),
      contactId: kunde.id,
      format: "zugferd",
      lines: [{ description: "Leistungen September", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 }],
    });
    return (await rechnungen.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand)).number!;
  }

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "ist"],
  ])("nennt je Umsatz Status und Vorschlag der Umsatzliste (%s, %s-Versteuerung)", async (kontenrahmen, versteuerung) => {
    const nummer = await mitRechnung(kontenrahmen, versteuerung);
    await bank.importStatement(
      actor,
      dkbCsv([
        ["10.10.26", "Erika Beispiel", "Reparatur eins", "119,00"],
        ["11.10.26", "Erika Beispiel", "Reparatur zwei", "119,00"],
        ["12.10.26", "Erika Beispiel", "Reparatur drei", "119,00"],
        ["13.10.26", "Nordwerk Software GmbH", `Rechnung ${nummer}`, "1.190,00"],
        ["14.10.26", "Unbekannt AG", "Etwas anderes", "42,00"],
        ["15.10.26", "Papierladen", "Einkauf", "-17,50"],
        ["16.10.26", "Paul Muster", "Teilweise gebucht", "200,00"],
      ]),
      null,
    );
    const buchen = async (purpose: string, amount: number) =>
      bank.allocate(actor, { kind: "kategorie", transactionId: await idVon(purpose), amount, kategorie: { kategorie: "erloese", steuersatz: 1900 } });
    // Aus zwei Buchungen lernt Haben den Vorschlag für die dritte
    await buchen("Reparatur eins", 119_00);
    await buchen("Reparatur zwei", 119_00);
    await buchen("Teilweise gebucht", 50_00);

    const [konto, ...weitere] = await werkzeug();
    expect(weitere).toEqual([]);
    const nach = Object.fromEntries(konto!.umsaetze.map((u) => [u.verwendungszweck, u]));
    expect(Object.fromEntries(Object.entries(nach).map(([zweck, u]) => [zweck, [u.status, u.vorschlag]]))).toEqual({
      "Reparatur drei": ["vorschlag", { text: "Erlöse 19 %", partei: null, bestaetigbar: true }],
      [`Rechnung ${nummer}`]: ["vorschlag", { text: `Rechnung ${nummer}`, partei: "Nordwerk Software GmbH", bestaetigbar: true }],
      "Etwas anderes": ["offen", null],
      Einkauf: ["belegFehlt", null],
      "Teilweise gebucht": ["teilweise", null],
    });
    expect(nach["Teilweise gebucht"]).toMatchObject({ betrag: 200, offen: 150 });
    expect(nach["Etwas anderes"]!.link).toBe(`http://localhost:3000/bank?umsatz=${await idVon("Etwas anderes")}`);

    const liste = await umsatzliste();
    expect(konto!.umsaetze.map((u) => [u.id, u.status, u.vorschlag?.bestaetigbar ?? false])).toEqual(
      liste.map((zeile) => [zeile.id, zeile.hint, zeile.bestaetigung !== null]),
    );

    // Seitenweise steht an jedem Umsatz dasselbe
    const einzeln = await Promise.all(konto!.umsaetze.map(async (_, offset) => (await werkzeug({ limit: 1, offset }))[0]!.umsaetze[0]));
    expect(einzeln).toEqual(konto!.umsaetze);
  });

  it("schreibt nichts: Lesen ändert weder Umsätze noch Zuordnungen", async () => {
    const stand = () => sql`select (select count(*)::int from allocations) as zuordnungen, (select count(*)::int from audit_log) as protokoll`;
    const vorher = await stand();
    await werkzeug();
    expect(await stand()).toEqual(vorher);
  });
});
