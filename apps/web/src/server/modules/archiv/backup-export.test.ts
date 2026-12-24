import { createHash } from "node:crypto";
import { parseDatevBuchungsstapel } from "@haben/import";
import { unzipSync } from "fflate";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

const now = new Date("2026-12-15T12:00:00Z");
const stapel = "datev/EXTF_Buchungsstapel.csv";
const text = (bytes?: Uint8Array) => new TextDecoder().decode(bytes);

async function entpacken(zip: AsyncIterable<Uint8Array>) {
  const teile = [];
  for await (const teil of zip) teile.push(teil);
  return unzipSync(Buffer.concat(teile));
}

describe.skipIf(!testDatabaseUrl)("Jahresarchiv im Backup (Postgres, #1093)", () => {
  let sql: postgres.Sql;
  let archiv: typeof import("./export.ts");
  let datev: typeof import("../auswertungen/index.ts");
  let buchhaltung: typeof import("../buchhaltung/index.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    archiv = await import("./export.ts");
    datev = await import("../auswertungen/index.ts");
    buchhaltung = await import("../buchhaltung/index.ts");
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate datev_personenkonten, journal_lines, journal_entries, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company, documents cascade`;
  });

  const stand = () => sql`select seq, hash from audit_chain`;

  async function rechnung(name: string, debitorNr?: number) {
    const { createContact } = await import("../stammdaten/index.ts");
    const { createDraft, finalizeInvoice } = await import("../rechnungen/index.ts");
    const kontakt = await createContact("test", {
      kundennummer: "",
      name,
      debitorNr,
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const entwurf = await createDraft("test", {
      contactId: kontakt.id,
      issueDate: "2026-05-04",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Std.", unitPrice: 100_00, taxRate: 1900 }],
    });
    await finalizeInvoice("test", entwurf.id, kleinunternehmerStand);
  }

  it("verwirft ein ZIP bei einer weiteren Buchung während des Exports", async () => {
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, iban, versteuerung, kontenrahmen)
        values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'DE89370400440532013000', 'ist', 'SKR03')`;
    await rechnung("Erste GmbH");
    async function* mitBuchung() {
      const zip = archiv.backupArchive(2026, now);
      const erstes = await zip.next();
      if (erstes.done) throw new Error("Archiv ist leer.");
      yield erstes.value;
      await rechnung("Weitere GmbH");
      yield* zip;
    }
    await expect(entpacken(mitBuchung())).rejects.toThrow("Buchungen geändert");
    expect((await entpacken(archiv.backupArchive(2026, now)))[stapel]).toBeDefined();
  }, 30_000);

  it.each([
    ["SKR03", "ist", "1400"],
    ["SKR04", "soll", "1200"],
  ] as const)("%s, %s: eine fehlende Nummer lässt das ganze Jahr auf Sammelkonten, Summen wie in der Saldenliste", async (rahmen, steuer, sammelkonto) => {
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, iban, versteuerung, kontenrahmen, datev_personenkonten_ab)
        values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'DE89370400440532013000', ${steuer}, ${rahmen}, 2026)`;
    await rechnung("Erste GmbH", 10042);
    const vorher = await stand();
    const zip = await entpacken(archiv.backupArchive(2026, now));
    const erster = parseDatevBuchungsstapel(zip[stapel]!);
    expect(erster.header).toMatchObject({ beraterNr: "1000", mandantNr: "1", kontenrahmen: rahmen });
    expect(text(zip["LIESMICH.txt"])).toMatch(/Platzhalter 1000.*Beraternummer.*\sPlatzhalter 1.*Mandantennummer/);
    expect(erster.bookings.every((b) => b.account === sammelkonto)).toBe(true);
    expect(await stand()).toEqual(vorher);
    expect(await sql`select * from datev_personenkonten`).toHaveLength(0);

    await datev.saveDatevNumbers("test", { beraterNr: "29098", mandantNr: "55003" });
    await datev.datevExport(2026, now, { role: "inhaber", id: "test" });
    const fest = await stand();
    const mitNummer = await entpacken(archiv.backupArchive(2026, now));
    expect(parseDatevBuchungsstapel(mitNummer[stapel]!).bookings.every((b) => b.account === "10042")).toBe(true);
    expect(text(mitNummer["LIESMICH.txt"])).not.toContain("Platzhalter 1000");
    expect(await stand()).toEqual(fest);

    await rechnung("Zweite GmbH");
    const beide = await stand();
    const archivMitStapel = await entpacken(archiv.backupArchive(2026, now));
    const bytes = archivMitStapel[stapel]!;
    const { bookings, header } = parseDatevBuchungsstapel(bytes);
    expect(header).toMatchObject({ beraterNr: "29098", mandantNr: "55003", kontenrahmen: rahmen });
    expect(text(archivMitStapel["LIESMICH.txt"])).toContain("Für das ganze Jahr gelten die Sammelkonten");
    expect(text(archivMitStapel["pruefsummen.sha256"])).toContain(`${createHash("sha256").update(bytes).digest("hex")}  ${stapel}`);
    expect(text(archivMitStapel["index.xml"])).not.toContain(stapel);
    expect(text(archivMitStapel["buchungen/journal.csv"])).toContain(sammelkonto);
    expect(Object.keys(archivMitStapel).some((p) => /^rechnungen\/.*\.pdf$/.test(p))).toBe(true);
    const summen = new Map<string, number>();
    for (const b of bookings) {
      const betrag = b.side === "S" ? b.amount : -b.amount;
      summen.set(b.account, (summen.get(b.account) ?? 0) + betrag);
      summen.set(b.contraAccount, (summen.get(b.contraAccount) ?? 0) - betrag);
    }
    const liste = await buchhaltung.saldenliste(buchhaltung.ledgerRange({ beginnMonat: 1 }, 2026));
    expect(summen.get(sammelkonto)).toBe(238_00);
    expect(summen).toEqual(new Map(liste.map((z) => [z.account, z.saldo])));
    expect(await stand()).toEqual(beide);
    expect(await sql`select count(*)::int as n from datev_personenkonten`).toEqual([{ n: 1 }]);
    expect((await entpacken(archiv.exportYear(2026, now)))[stapel]).toBeUndefined();
  });

  it.each([
    ["SKR03", "soll", "1400"],
    ["SKR04", "ist", "1200"],
  ] as const)(
    "%s, %s: Vorjahresarchiv der GmbH enthält den Stapel bis September und die Rechnung vom Mai",
    async (rahmen, steuer, konto) => {
      await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, iban, versteuerung, kontenrahmen, rechtsform, wirtschaftsjahr_beginn)
        values (1, 'Test GmbH', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'DE89370400440532013000', ${steuer}, ${rahmen}, 'gmbh', 10)`;
      await rechnung("Erste GmbH");
      const vorher = await stand();
      const zip = await entpacken(archiv.backupArchive(2025, now));
      const { header, bookings } = parseDatevBuchungsstapel(zip[stapel]!);
      expect(header).toMatchObject({ dateFrom: "2025-10-01", dateTo: "2026-09-30", kontenrahmen: rahmen });
      expect(bookings.filter((b) => b.account === konto).reduce((sum, b) => sum + (b.side === "S" ? b.amount : -b.amount), 0)).toBe(119_00);
      expect(text(zip["LIESMICH.txt"])).toContain("2025-10-01 bis 2026-09-30");
      expect(await stand()).toEqual(vorher);
    },
    30_000,
  );

  it("bei abweichendem Wirtschaftsjahr enthält der Stapel den laufenden Zeitraum und nennt ihn", async () => {
    await sql`insert into company (id, name, wirtschaftsjahr_beginn) values (1, 'Testfirma', 10)`;
    const zip = await entpacken(archiv.backupArchive(2026, now));
    expect(parseDatevBuchungsstapel(zip[stapel]!).header).toMatchObject({ dateFrom: "2026-10-01", dateTo: "2027-09-30" });
    expect(text(zip["LIESMICH.txt"])).toContain("2026-10-01 bis 2027-09-30");
  });

  it("ein fehlender Beleg lässt den Backup-Export scheitern, der Download behält FEHLER.txt", async () => {
    await sql`insert into company (id, name) values (1, 'Testfirma')`;
    await sql`insert into documents (sha256, filename, mime_type, size, net, tax, gross, document_date)
       values (${"f".repeat(64)}, 'nicht-da.pdf', 'application/pdf', 6, 0, 0, 0, '2026-01-03')`;
    const vorher = await stand();
    await expect(entpacken(archiv.backupArchive(2026, now))).rejects.toThrow("Unvollständiges Jahresarchiv");
    expect(await stand()).toEqual(vorher);
    const probleme: string[] = [];
    const download = await entpacken(archiv.exportYear(2026, now, probleme));
    expect(probleme).toEqual([expect.stringContaining("nicht-da.pdf")]);
    expect(text(download["FEHLER.txt"])).toContain(probleme[0]);
  });

  it("legt beim Lesen keine Firma an", async () => {
    const vorher = await stand();
    await expect(entpacken(archiv.backupArchive(2026, now))).rejects.toThrow("Lesezugriff");
    expect(await stand()).toEqual(vorher);
  });
});
