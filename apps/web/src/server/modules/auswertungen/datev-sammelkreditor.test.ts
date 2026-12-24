import { parseDatevBuchungsstapel } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

function dkbCsv(rows: string[][]) {
  const header = `"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n`;
  const columns = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  return new TextEncoder().encode(`${header + columns + rows.map((r) => r.map((c) => `"${c}"`).join(";")).join("\n")}\n`);
}

const SAMMELKONTO = { SKR03: "1600", SKR04: "3300" } as const;

/*
 * Sammelkreditor für Belege ohne Lieferant (#1439): Einstellung, Prüfung gegen vergebene Nummern, Freihalten und Export.
 * Bereich der Kreditoren 70000 bis 99999 nach DATEV-Kontenrahmen SKR 03 und SKR 04, gültig für 2026, jeweils S. 36.
 */
describe.skipIf(!testDatabaseUrl)("DATEV-Export: Sammelkreditor für Belege ohne Lieferant (Postgres, #1439)", () => {
  let datev: typeof import("./datev-export.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let documents: typeof import("../belege/documents.ts");
  let bank: typeof import("../bank/index.ts");
  let ledger: typeof import("../buchhaltung/ledger.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const inhaber = { id: actor, role: "inhaber" as const };
  const steuerberatung = { id: "steuerberatung-user", role: "steuerberatung" as const };
  const ANFANG_2026 = new Date(2026, 0, 1);
  const HERBST_2026 = new Date(2026, 9, 4);
  let fileSeq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    datev = await import("./datev-export.ts");
    contacts = await import("../stammdaten/contacts.ts");
    documents = await import("../belege/documents.ts");
    bank = await import("../bank/index.ts");
    ledger = await import("../buchhaltung/ledger.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function reset(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate datev_personenkonten, reserved_ledger_accounts, document_cancellations, allocations, bank_transactions, bank_imports,
      bank_accounts, cash_entries, journal_lines, journal_entries, document_amounts, documents, contact_versions, contacts, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
              datev_berater_nr, datev_mandant_nr)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE136695976', 'BY',
              'DE89370400440532013000', ${versteuerung}, ${kontenrahmen}, '29098', '55003')`;
  }

  const einstellung = (sammelkreditor: number | null, extra: { personenkontenAb?: number | null; bestaetigt?: boolean } = {}) => ({
    beraterNr: "29098",
    mandantNr: "55003",
    personenkontenAb: 2026,
    sammelkreditor,
    ...extra,
  });

  const lieferant = (name: string, extra: Record<string, unknown> = {}) => ({
    kundennummer: "",
    name,
    strasse: "Hafenstraße 5",
    plz: "20457",
    ort: "Hamburg",
    land: "DE",
    email: "",
    ustId: "",
    iban: "",
    leitwegId: "",
    defaultFormat: null,
    isCustomer: false,
    isSupplier: true,
    ...extra,
  });

  /** Gebuchter Beleg ohne Lieferanten aus den Kontakten, etwa ein Parkschein; nur der Name des Lieferanten ist Pflicht */
  async function beleg(supplierContactId: string | null, gross: number, date = "2026-05-10") {
    fileSeq++;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, fileSeq % 256, 7, 31]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `parkschein-${fileSeq}.jpg` });
    const net = Math.round(gross / 1.19);
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Parkhaus am Hafen",
        supplierUstId: "",
        supplierContactId,
        invoiceNumber: `P-${fileSeq}`,
        documentDate: date,
        dueDate: null,
        category: "buero",
        payment: "bank",
        note: "",
        reverseCharge: null,
        asset: null,
        amounts: [{ taxRate: 1900, net, tax: gross - net }],
      } as never),
    );
    await documents.bookDocument(actor, id);
    return id;
  }

  async function bezahlen(documentId: string, amount: number, date: string) {
    const label = `Zahlung ${documentId.slice(0, 8)}`;
    const euros = (Math.abs(amount) / 100).toFixed(2).replace(".", ",");
    const row = [date, date, "Gebucht", "Testfirma", "Parkhaus am Hafen", label, "Ausgang", "DE02100100100006820101", `-${euros}`, "", "", ""];
    await bank.importStatement(actor, { bytes: dkbCsv([row]), filename: `${label}.csv` }, null);
    const [tx] = await sql`select id from bank_transactions where purpose = ${label}`;
    await bank.allocate(actor, { kind: "document", transactionId: tx!.id, documentId, amount: -amount });
  }

  const salden = (bytes: Uint8Array) => {
    const saldo = new Map<string, number>();
    for (const b of parseDatevBuchungsstapel(bytes).bookings) {
      saldo.set(b.account, (saldo.get(b.account) ?? 0) + b.amount);
      saldo.set(b.contraAccount, (saldo.get(b.contraAccount) ?? 0) - b.amount);
    }
    return saldo;
  };

  /** Konto, Gegenkonto und Betrag je Zeile: Ein erneuter Export desselben Zeitraums soll dieselben Konten liefern */
  const buchungen = (bytes: Uint8Array) => parseDatevBuchungsstapel(bytes).bookings.map((b) => [b.account, b.contraAccount, b.amount]);

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "%s, %s: Belege ohne Lieferanten gehen auf den Sammelkreditor, sein Saldo ist der des Sammelkontos, festgeschrieben wird nichts",
    async (kr, versteuerung) => {
      await reset(kr, versteuerung);
      await datev.saveDatevNumbers(actor, einstellung(70000), ANFANG_2026);
      // Parkschein 11,90 € bezahlt, Tankquittung 23,80 € offen
      const parkschein = await beleg(null, 11_90);
      await bezahlen(parkschein, 11_90, "2026-05-12");
      await beleg(null, 23_80, "2026-06-01");

      const vomInhaber = await datev.datevExport(2026, HERBST_2026, inhaber);
      const saldo = salden(vomInhaber.bytes);
      expect(saldo.has(SAMMELKONTO[kr])).toBe(false);
      expect(saldo.get("70000")).toBe(-23_80);
      const liste = await ledger.saldenliste(ledger.ledgerRange({ beginnMonat: 1 }, 2026));
      for (const zeile of liste) expect(saldo.get(zeile.account === SAMMELKONTO[kr] ? "70000" : zeile.account) ?? 0, zeile.account).toBe(zeile.saldo);
      expect(liste.find((z) => z.account === SAMMELKONTO[kr])?.saldo).toBe(-23_80);

      // Der Sammelkreditor 70000 ist keine festgeschriebene Nummer eines Kontakts (#1093).
      const backup = await datev.datevBackup(2026, HERBST_2026);
      const gesichert = salden(backup.bytes);
      expect(gesichert.has("70000")).toBe(false);
      for (const zeile of liste) expect(gesichert.get(zeile.account) ?? 0, zeile.account).toBe(zeile.saldo);

      // Kein Kontakt trägt ihn: nichts festgeschrieben, die Steuerberatung lädt denselben Stapel ohne Export des Inhabers
      expect(await sql`select count(*)::int as n from datev_personenkonten`).toEqual([{ n: 0 }]);
      const vonDerSteuerberatung = await datev.datevExport(2026, HERBST_2026, steuerberatung);
      expect(Buffer.from(vonDerSteuerberatung.bytes).equals(Buffer.from(vomInhaber.bytes))).toBe(true);
    },
    20_000,
  );

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "ist"],
  ] as const)(
    "%s, %s: Storno nach dem abgegebenen Stapel gleicht den Sammelkreditor aus wie den Kreditor eines Lieferanten (#452)",
    async (kr, versteuerung) => {
      await reset(kr, versteuerung);
      await sql`delete from vat_returns`;
      await datev.saveDatevNumbers(actor, einstellung(70000), ANFANG_2026);
      const papierwerk = await contacts.createContact(actor, lieferant("Papierwerk Süd AG", { kreditorNr: 70001 }));
      const mitLieferant = await beleg(papierwerk.id, 119_00, "2026-11-20");
      const parkschein = await beleg(null, 11_90, "2026-11-20");
      // Der Stapel 2026 geht Anfang 2027 an die Kanzlei, beide Belege sind offen
      await sql`insert into vat_returns (year, month, status, kz81, kz86, kz66, kz83, sent_at) values (2026, 11, 'sent', 0, 0, 0, 0, now())`;
      const stapel2026 = salden((await datev.datevExport(2026, new Date(2027, 0, 5), inhaber)).bytes);
      expect([stapel2026.get("70001"), stapel2026.get("70000")]).toEqual([-119_00, -11_90]);
      // Danach storniert; November ist gemeldet, also tragen beide Stornos den Tag des Stornos im Januar 2027
      const { cancelDocument } = await import("../belege/cancellation.ts");
      for (const id of [mitLieferant, parkschein])
        expect((await cancelDocument(actor, id, { reason: "doppelt erfasst" }, "2027-01-12")).date).toBe("2027-01-12");
      const stapel2027 = salden((await datev.datevExport(2027, new Date(2027, 1, 1), inhaber)).bytes);
      await sql`delete from vat_returns`;

      // Bei der Kanzlei, über beide abgegebenen Stapel: Jeder Kreditor ist ausgeglichen, das Sammelkonto kommt nicht vor
      const summe = (konto: string) => (stapel2026.get(konto) ?? 0) + (stapel2027.get(konto) ?? 0);
      expect(summe("70001")).toBe(0);
      expect({ sammelkreditor: summe("70000"), sammelkonto: summe(SAMMELKONTO[kr]) }).toEqual({ sammelkreditor: 0, sammelkonto: 0 });
    },
    20_000,
  );

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "%s, %s: bezahlter Beleg ohne Lieferanten, im Folgejahr samt Zahlung storniert: der Stapel des Belegs bleibt gleich, der Sammelkreditor gleicht sich aus",
    async (kr, versteuerung) => {
      await reset(kr, versteuerung);
      await sql`delete from vat_returns`;
      await datev.saveDatevNumbers(actor, einstellung(70000), ANFANG_2026);
      const parkschein = await beleg(null, 11_90, "2026-11-20");
      await bezahlen(parkschein, 11_90, "2026-11-23");
      await sql`insert into vat_returns (year, month, status, kz81, kz86, kz66, kz83, sent_at) values (2026, 11, 'sent', 0, 0, 0, 0, now())`;
      const ABGABE_2026 = new Date(2027, 0, 5);
      const erster = (await datev.datevExport(2026, ABGABE_2026, inhaber)).bytes;
      // Beleg und Zahlung auf dem Sammelkreditor, ausgeglichen
      expect(salden(erster).get("70000")).toBe(0);
      // Im Januar storniert, die Zahlung wird mit aufgehoben; beides am Tag des Stornos
      const [zuordnung] = await sql`select id from allocations where document_id = ${parkschein}`;
      const { cancelDocument } = await import("../belege/cancellation.ts");
      const storno = await cancelDocument(actor, parkschein, { reason: "doppelt erfasst", allocationIds: [zuordnung!.id] }, "2027-01-12");
      expect(storno.date).toBe("2027-01-12");
      const stapel2027 = salden((await datev.datevExport(2027, new Date(2027, 1, 1), inhaber)).bytes);
      const erneut = (await datev.datevExport(2026, ABGABE_2026, inhaber)).bytes;
      await sql`delete from vat_returns`;

      expect(buchungen(erneut)).toEqual(buchungen(erster));
      expect(stapel2027.get("70000")).toBe(0);
      for (const stapel of [salden(erster), stapel2027]) expect(stapel.has(SAMMELKONTO[kr])).toBe(false);
    },
    20_000,
  );

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "ist"],
  ] as const)(
    "%s, %s: Storno in einem späteren Monat: der Monatsstapel des Belegs bleibt beim erneuten Export gleich, der Sammelkreditor gleicht sich aus",
    async (kr, versteuerung) => {
      await reset(kr, versteuerung);
      await sql`delete from vat_returns`;
      await datev.saveDatevNumbers(actor, einstellung(70000), ANFANG_2026);
      const parkschein = await beleg(null, 11_90, "2026-05-10");
      await sql`insert into vat_returns (year, month, status, kz81, kz86, kz66, kz83, sent_at) values (2026, 5, 'sent', 0, 0, 0, 0, now())`;
      const mai = (await datev.datevExport(2026, HERBST_2026, inhaber, "m5")).bytes;
      expect(salden(mai).get("70000")).toBe(-11_90);
      const { cancelDocument } = await import("../belege/cancellation.ts");
      expect((await cancelDocument(actor, parkschein, { reason: "doppelt erfasst" }, "2026-06-15")).date).toBe("2026-06-15");
      const juni = salden((await datev.datevExport(2026, HERBST_2026, inhaber, "m6")).bytes);
      const maiErneut = (await datev.datevExport(2026, HERBST_2026, inhaber, "m5")).bytes;
      await sql`delete from vat_returns`;

      expect(buchungen(maiErneut)).toEqual(buchungen(mai));
      expect({ sammelkreditor: -11_90 + (juni.get("70000") ?? 0), sammelkonto: juni.get(SAMMELKONTO[kr]) ?? 0 }).toEqual({ sammelkreditor: 0, sammelkonto: 0 });
      expect(juni.has(SAMMELKONTO[kr])).toBe(false);
    },
    20_000,
  );

  it("fragt beim ersten Eintragen nach einer Bestätigung, wenn ein Jahr mit Personenkonten ein Storno-Paar ohne Lieferanten hat", async () => {
    await reset("SKR03", "ist");
    await sql`delete from vat_returns`;
    await datev.saveDatevNumbers(actor, einstellung(null), ANFANG_2026);
    const { cancelDocument } = await import("../belege/cancellation.ts");
    const parkschein = await beleg(null, 11_90, "2026-03-02");
    await cancelDocument(actor, parkschein, { reason: "doppelt erfasst" }, "2026-03-04");
    // Ohne Sammelkreditor steht das Paar auf dem Sammelkonto (#452), so kann es schon bei der Steuerberatung liegen
    const ohneBytes = (await datev.datevExport(2026, HERBST_2026, inhaber)).bytes;
    const ohne = salden(ohneBytes);
    expect([ohne.get("1600"), ohne.has("70000")]).toEqual([0, false]);

    const JUNI = new Date(2026, 5, 1);
    await expect(datev.saveDatevNumbers(actor, einstellung(70000), JUNI)).rejects.toThrow(
      "Die Änderung betrifft den Buchungsstapel für 2026, der schon Buchungen hat. Ein schon an die Steuerberatung gegebener Stapel sieht danach anders aus; bestätige das ausdrücklich.",
    );
    expect((await sql`select datev_sammelkreditor from company`)[0]!.datev_sammelkreditor).toBeNull();
    await datev.saveDatevNumbers(actor, einstellung(70000, { bestaetigt: true }), JUNI);
    const mit = salden((await datev.datevExport(2026, HERBST_2026, inhaber)).bytes);
    expect([mit.get("70000"), mit.has("1600")]).toEqual([0, false]);
    // Geändert geht das Paar auf die neue Nummer, geleert zurück aufs Sammelkonto wie ohne Sammelkreditor
    await datev.saveDatevNumbers(actor, einstellung(70005, { bestaetigt: true }), JUNI);
    expect(salden((await datev.datevExport(2026, HERBST_2026, inhaber)).bytes).get("70005")).toBe(0);
    await datev.saveDatevNumbers(actor, einstellung(null, { bestaetigt: true }), JUNI);
    expect(buchungen((await datev.datevExport(2026, HERBST_2026, inhaber)).bytes)).toEqual(buchungen(ohneBytes));
  });

  it("nennt beim ersten Eintragen beide Jahre eines Storno-Paars über die Jahresgrenze, auch der Karte für das Häkchen", async () => {
    await reset("SKR04", "soll");
    await sql`delete from vat_returns`;
    await datev.saveDatevNumbers(actor, einstellung(null), ANFANG_2026);
    const parkschein = await beleg(null, 11_90, "2026-11-20");
    // November gemeldet: Der Storno bekommt den Tag des Stornos im Januar 2027, das Original bleibt in 2026
    await sql`insert into vat_returns (year, month, status, kz81, kz86, kz66, kz83, sent_at) values (2026, 11, 'sent', 0, 0, 0, 0, now())`;
    const { cancelDocument } = await import("../belege/cancellation.ts");
    expect((await cancelDocument(actor, parkschein, { reason: "doppelt erfasst" }, "2027-01-12")).date).toBe("2027-01-12");
    await sql`delete from vat_returns`;

    const FEBRUAR_2027 = new Date(2027, 1, 1);
    // Die Karte zeigt das Häkchen nach diesen Jahren (DatevCard, sammelkreditorBetroffen); ohne sie lehnte nur der Server ab
    expect((await datev.datevNumbers(FEBRUAR_2027)).stornoJahre).toEqual([2026, 2027]);
    await expect(datev.saveDatevNumbers(actor, einstellung(70000), FEBRUAR_2027)).rejects.toThrow(
      /^Die Änderung betrifft die Buchungsstapel für 2026 und 2027,/,
    );
  });

  it("fragt beim ersten Eintragen nicht, wenn Storno-Paare einen Lieferanten haben oder vor den Personenkonten liegen", async () => {
    await reset("SKR04", "soll");
    await sql`delete from vat_returns`;
    await datev.saveDatevNumbers(actor, einstellung(null), ANFANG_2026);
    const { cancelDocument } = await import("../belege/cancellation.ts");
    const papierwerk = await contacts.createContact(actor, lieferant("Papierwerk Süd AG", { kreditorNr: 70001 }));
    await cancelDocument(actor, await beleg(papierwerk.id, 119_00, "2026-03-02"), { reason: "doppelt erfasst" }, "2026-03-04");
    await cancelDocument(actor, await beleg(null, 11_90, "2025-12-01"), { reason: "doppelt erfasst" }, "2025-12-03");
    await datev.saveDatevNumbers(actor, einstellung(70000), new Date(2026, 5, 1));
    expect((await sql`select datev_sammelkreditor from company`)[0]!.datev_sammelkreditor).toBe(70000);
  });

  it("ohne Eintrag lehnt der Export einen Beleg ohne Lieferanten ab wie bisher", async () => {
    await reset("SKR03", "soll");
    await datev.saveDatevNumbers(actor, einstellung(null), ANFANG_2026);
    expect((await datev.datevNumbers(HERBST_2026)).sammelkreditor).toBeNull();
    await beleg(null, 11_90);
    await expect(datev.datevExport(2026, HERBST_2026, inhaber)).rejects.toThrow(`- Beleg P-${fileSeq}: ohne Lieferanten aus den Kontakten`);
  });

  it("nimmt nur Kreditoren von 70000 bis 99999 an, nennt das Feld und speichert sonst nichts", async () => {
    await reset("SKR04", "ist");
    for (const nr of [69999, 100000, 10042]) {
      await expect(datev.saveDatevNumbers(actor, einstellung(nr), ANFANG_2026)).rejects.toMatchObject({
        message: "Kreditor: 70000 bis 99999 (fünfstellig, nach DATEV-Kontenrahmen)",
        felder: ["sammelkreditor"],
      });
    }
    await datev.saveDatevNumbers(actor, einstellung(99999), ANFANG_2026);
    expect((await datev.datevNumbers(HERBST_2026)).sammelkreditor).toBe(99999);
    expect(await sql`select count(*)::int as n from reserved_ledger_accounts`).toEqual([{ n: 1 }]);
  });

  it("lehnt eine Nummer ab, die an einem Kontakt steht oder stand, freigehalten ist oder im Journal steht", async () => {
    await reset("SKR03", "ist");
    await datev.saveDatevNumbers(actor, einstellung(null), ANFANG_2026);
    await contacts.createContact(actor, lieferant("Papierwerk Süd AG", { kreditorNr: 70001 }));
    // Früherer Stand: 70002 stand an der Druckerei, bevor sie 70004 bekam
    const druckerei = await contacts.createContact(actor, lieferant("Druckerei Nord KG", { kreditorNr: 70002 }));
    await contacts.updateContact(actor, druckerei.id, lieferant("Druckerei Nord KG", { kreditorNr: 70004 }));
    // Gelöscht (#3830): 70005 stand an einem Kontakt, den es nicht mehr gibt
    const geloescht = await contacts.createContact(actor, lieferant("Kartonage West GmbH", { kreditorNr: 70005 }));
    const { deleteContact } = await import("../stammdaten/index.ts");
    await deleteContact(actor, geloescht.id);
    // Freigehalten für einen gelöschten Kontakt aus einem Umzug
    await sql`insert into reserved_ledger_accounts (role, number, source, partner_name) values ('kreditor', 70006, 'sevdesk', 'Alte Firma KG')`;
    // Buchung aus einem Belegimport direkt auf einen Kreditor (#2777)
    const { withActor } = await import("../../db/actor.ts");
    await withActor(actor, async (tx) =>
      ledger.post(tx, await ledger.openBooks(tx), {
        date: "2026-02-01",
        description: "Eingangsrechnung aus dem Belegimport",
        sourceType: "eroeffnung",
        sourceId: crypto.randomUUID(),
        lines: [
          { account: "4930", debit: 50_00, credit: 0, taxCode: null },
          { account: "70009", debit: 0, credit: 50_00, taxCode: null },
        ],
      }),
    );

    const fehler = (nr: number) =>
      datev.saveDatevNumbers(actor, einstellung(nr), ANFANG_2026).then(
        () => null,
        (e: Error & { felder?: string[] }) => [e.message, e.felder],
      );
    expect(await fehler(70001)).toEqual(["Kreditor 70001 gehört in Haben schon zu „Papierwerk Süd AG“.", ["sammelkreditor"]]);
    expect(await fehler(70002)).toEqual(["Kreditor 70002 gehört in Haben schon zu „Druckerei Nord KG“.", ["sammelkreditor"]]);
    expect(await fehler(70005)).toEqual(["Kreditor 70005 stand in Haben schon an dem gelöschten Kontakt „Kartonage West GmbH“.", ["sammelkreditor"]]);
    expect(await fehler(70006)).toEqual([
      "Kreditor 70006 gehört in Haben schon zu dem gelöschten Kontakt „Alte Firma KG“ aus sevDesk (freigehalten).",
      ["sammelkreditor"],
    ]);
    expect(await fehler(70009)).toEqual(["Auf Kreditor 70009 gehen schon Buchungen im Journal, etwa aus einem Belegimport.", ["sammelkreditor"]]);
    expect((await sql`select datev_sammelkreditor from company`)[0]!.datev_sammelkreditor).toBeNull();
    // Eine nie vergebene geht
    await datev.saveDatevNumbers(actor, einstellung(70003), ANFANG_2026);
    expect((await sql`select datev_sammelkreditor from company`)[0]!.datev_sammelkreditor).toBe(70003);
  });

  it("gibt dieselbe Nummer nicht zugleich an einen Kontakt und als Sammelkreditor, wenn beides gleichzeitig gespeichert wird", async () => {
    await reset("SKR03", "soll");
    await datev.saveDatevNumbers(actor, einstellung(null), ANFANG_2026);
    const ergebnis = (p: Promise<unknown>) =>
      p.then(
        () => "gespeichert",
        (e: Error) => e.message,
      );
    // Außerhalb der haltenden Transaktion fragen: In ihr bliebe pg_stat_activity auf dem Stand der ersten Abfrage
    const wartende = async (anzahl: number) => {
      while ((await sql`select 1 from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`).length < anzahl)
        await new Promise((r) => setTimeout(r, 20));
    };
    let kontakt: Promise<string> | undefined;
    let einstellungSpeichern: Promise<string> | undefined;
    // Die Firmenzeile halten, bis beide Wege warten: erst das Kontaktformular, dann die Einstellung. Ohne die Sperre in
    // sammelkreditorSetzen (lockLedgerAccounts) verhaken sich beide in der Kette des Audit-Logs, und das Speichern scheitert
    await sql.begin(async (t) => {
      await t`select id from company where id = 1 for update`;
      kontakt = ergebnis(contacts.createContact(actor, lieferant("Papierwerk Süd AG", { kreditorNr: 70000 })));
      await wartende(1);
      einstellungSpeichern = ergebnis(datev.saveDatevNumbers(actor, einstellung(70000), ANFANG_2026));
      await wartende(2);
    });
    expect({ kontakt: await kontakt, einstellung: await einstellungSpeichern }).toEqual({
      kontakt: "gespeichert",
      einstellung: "Kreditor 70000 gehört in Haben schon zu „Papierwerk Süd AG“.",
    });
    expect((await sql`select datev_sammelkreditor from company`)[0]!.datev_sammelkreditor).toBeNull();
  });

  it("hält die Nummer frei: kein Kontakt bekommt sie, weder von Hand noch bei der Vergabe im Export", async () => {
    await reset("SKR03", "soll");
    await datev.saveDatevNumbers(actor, einstellung(70000), ANFANG_2026);
    expect((await sql`select role, number, source, partner_name from reserved_ledger_accounts`).map((r) => ({ ...r }))).toEqual([
      { role: "kreditor", number: 70000, source: "sammelkreditor", partner_name: null },
    ]);
    await expect(contacts.createContact(actor, lieferant("Papierwerk Süd AG", { kreditorNr: 70000 }))).rejects.toMatchObject({
      message: "Kreditor 70000 ist freigehalten: Sie ist oder war der Sammelkreditor des DATEV-Exports.",
    });
    // Ein Lieferant ohne Nummer bekommt beim Export die nächste freie, nicht den Sammelkreditor
    const papierwerk = await contacts.createContact(actor, lieferant("Papierwerk Süd AG"));
    await beleg(papierwerk.id, 119_00);
    await beleg(null, 11_90);
    const saldo = salden((await datev.datevExport(2026, HERBST_2026, inhaber)).bytes);
    expect([saldo.get("70001"), saldo.get("70000")]).toEqual([-119_00, -11_90]);
    expect((await sql`select kreditor_nr from contacts`)[0]!.kreditor_nr).toBe(70001);
    // Speichern ohne Änderung der Nummer, etwa einer neuen Mandantennummer, prüft sie nicht noch einmal
    await datev.saveDatevNumbers(actor, { ...einstellung(70000), mandantNr: "55004" }, HERBST_2026);
    expect((await sql`select datev_mandant_nr, datev_sammelkreditor from company`).map((r) => ({ ...r }))).toEqual([
      { datev_mandant_nr: "55004", datev_sammelkreditor: 70000 },
    ]);
  });

  it("nimmt ohne DATEV-Personenkonten keinen neuen Sammelkreditor an und hält dann nichts frei", async () => {
    await reset("SKR03", "soll");
    await expect(datev.saveDatevNumbers(actor, einstellung(99990, { personenkontenAb: null }), ANFANG_2026)).rejects.toThrow(
      "Den Sammelkreditor gibt es nur mit DATEV-Personenkonten; wähle dafür zuerst ein Jahr.",
    );
    expect((await sql`select datev_sammelkreditor from company`)[0]!.datev_sammelkreditor).toBeNull();
    expect(await sql`select count(*)::int as n from reserved_ledger_accounts`).toEqual([{ n: 0 }]);
    // Ein gespeicherter bleibt, wenn die Personenkonten ohne Angabe zum Sammelkreditor aus gehen; leeren geht auch dann
    await datev.saveDatevNumbers(actor, einstellung(70000), ANFANG_2026);
    await datev.saveDatevNumbers(actor, { beraterNr: "29098", mandantNr: "55003", personenkontenAb: null }, ANFANG_2026);
    expect((await sql`select datev_sammelkreditor from company`)[0]!.datev_sammelkreditor).toBe(70000);
    await datev.saveDatevNumbers(actor, einstellung(null, { personenkontenAb: null }), ANFANG_2026);
    expect((await sql`select datev_sammelkreditor from company`)[0]!.datev_sammelkreditor).toBeNull();
  });

  it("verschiebt die fortlaufende Vergabe an Kontakte nicht: Nach Sammelkreditor 90000 bekommt der nächste Lieferant 70000", async () => {
    await reset("SKR03", "soll");
    await datev.saveDatevNumbers(actor, einstellung(90000), ANFANG_2026);
    const papierwerk = await contacts.createContact(actor, lieferant("Papierwerk Süd AG"));
    await beleg(papierwerk.id, 119_00);
    await datev.datevExport(2026, HERBST_2026, inhaber);
    expect((await sql`select kreditor_nr from contacts`)[0]!.kreditor_nr).toBe(70000);
  });

  it("überspringt bei der Vergabe auch einen früheren Sammelkreditor, der noch freigehalten ist", async () => {
    await reset("SKR03", "soll");
    // Erst 70000, dann 70001: Beide sind freigehalten, nur 70001 steht in den Einstellungen
    await datev.saveDatevNumbers(actor, einstellung(70000), ANFANG_2026);
    await datev.saveDatevNumbers(actor, einstellung(70001), ANFANG_2026);
    const papierwerk = await contacts.createContact(actor, lieferant("Papierwerk Süd AG"));
    await beleg(papierwerk.id, 119_00);
    await datev.datevExport(2026, HERBST_2026, inhaber);
    expect((await sql`select kreditor_nr from contacts`)[0]!.kreditor_nr).toBe(70002);
  });

  it("ändert oder leert ihn für Jahre mit Buchungen bis heute nur mit Bestätigung; die alte Nummer bleibt freigehalten", async () => {
    await reset("SKR04", "ist");
    await datev.saveDatevNumbers(actor, einstellung(null), ANFANG_2026);
    // Das erste Eintragen ändert keinen abgegebenen Stapel: ohne Eintrag lehnte der Export solche Belege ab
    await beleg(null, 11_90, "2026-03-02");
    await datev.saveDatevNumbers(actor, einstellung(70000), new Date(2026, 5, 1));
    await expect(datev.saveDatevNumbers(actor, einstellung(70005), new Date(2026, 5, 1))).rejects.toThrow(
      "Die Änderung betrifft den Buchungsstapel für 2026, der schon Buchungen hat. Ein schon an die Steuerberatung gegebener Stapel sieht danach anders aus; bestätige das ausdrücklich.",
    );
    await expect(datev.saveDatevNumbers(actor, einstellung(null), new Date(2026, 5, 1))).rejects.toThrow(/betrifft den Buchungsstapel für 2026/);
    expect((await sql`select datev_sammelkreditor from company`)[0]!.datev_sammelkreditor).toBe(70000);

    await datev.saveDatevNumbers(actor, einstellung(70005, { bestaetigt: true }), new Date(2026, 5, 1));
    expect(salden((await datev.datevExport(2026, HERBST_2026, inhaber)).bytes).get("70005")).toBe(-11_90);
    expect((await sql`select number from reserved_ledger_accounts order by number`).map((r) => r.number)).toEqual([70000, 70005]);
    await expect(contacts.createContact(actor, lieferant("Papierwerk Süd AG", { kreditorNr: 70000 }))).rejects.toThrow(/freigehalten/);
    // Zurück auf die frühere Nummer geht: Sie war nie an einem Kontakt
    await datev.saveDatevNumbers(actor, einstellung(70000, { bestaetigt: true }), new Date(2026, 5, 1));
    // Geleert lehnt der Export wieder ab
    await datev.saveDatevNumbers(actor, einstellung(null, { bestaetigt: true }), new Date(2026, 5, 1));
    await expect(datev.datevExport(2026, HERBST_2026, inhaber)).rejects.toThrow(/ohne Lieferanten aus den Kontakten/);
    expect((await sql`select number from reserved_ledger_accounts order by number`).map((r) => r.number)).toEqual([70000, 70005]);
  });
});
