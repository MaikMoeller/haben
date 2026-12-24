import { unzipSync } from "fflate";
import { expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Kontoauszüge im Jahresarchiv (#2546): die Dateien, je Auszug eine Zeile in bank/kontoauszuege.csv und je Umsatz eine in
 * bank/kontoauszug-umsaetze.csv. Auszüge ausgeschlossener Konten fehlen.
 */

it.skipIf(!testDatabaseUrl)(
  "Jahresarchiv enthält Kontoauszüge samt Zuordnung zu den Umsätzen",
  async () => {
    const sql = await setupTestDb();
    try {
      const { exportYear } = await import("./export.ts");
      const bank = await import("../bank/index.ts");
      const [calendar] = await sql<{ year: number }[]>`select extract(year from now() at time zone 'Europe/Berlin')::int - 1 as year`;
      const year = calendar!.year;
      const actor = "test-auszug-archiv";
      const konto = await bank.createAccount(actor, { name: "Geschäftskonto", iban: "DE45 1203 0000 1234 5678 90" });
      const { transactionId } = await bank.umsatzEintragen(actor, {
        id: crypto.randomUUID(),
        bankAccountId: konto.id,
        bookingDate: `${year}-03-02`,
        amount: 119_00,
        counterpartyName: "Testkunde",
      });
      const bytes = new TextEncoder().encode("%PDF-1.7\nMärz\n%%EOF");
      const angaben = {
        bankAccountId: konto.id,
        periodFrom: `${year}-03-01`,
        periodTo: `${year}-03-31`,
        number: "3",
        openingBalance: 1_000_00,
        closingBalance: 1_119_00,
        transactionIds: [transactionId],
      };
      const { id } = await bank.auszugAnlegen(actor, angaben, { bytes, filename: "Auszug März.pdf" });
      await bank.auszugFestschreiben(actor, id);

      const chunks: Uint8Array[] = [];
      for await (const chunk of exportYear(year)) chunks.push(chunk);
      const files = unzipSync(Buffer.concat(chunks));
      const datei = (path: string) => new TextDecoder().decode(files[path]);
      const zeilen = (path: string) => datei(path).replace(/^﻿/, "").trimEnd().split("\r\n");

      expect(zeilen("bank/kontoauszuege.csv")).toEqual([
        "Konto;Auszugsnummer;Von;Bis;Anfangssaldo;Endsaldo;Festgeschrieben;Storniert;Datei;Auszug-ID",
        expect.stringMatching(
          new RegExp(`^DE45120300001234567890;3;${year}-03-01;${year}-03-31;1000,00;1119,00;[^;]+;;kontoauszuege/${id}/Auszug-Maerz\\.pdf;${id}$`),
        ),
      ]);
      expect(zeilen("bank/kontoauszug-umsaetze.csv")).toEqual([
        "Auszug-ID;Buchungsdatum;Betrag;Gegenpartei;Umsatz-ID",
        `${id};${year}-03-02;119,00;Testkunde;${transactionId}`,
      ]);
      expect(Buffer.from(files[`bank/kontoauszuege/${id}/Auszug-Maerz.pdf`]!)).toEqual(Buffer.from(bytes));
      expect(datei("index.xml")).toContain("kontoauszuege.csv");
      expect(datei("LIESMICH.txt")).toContain("bank/kontoauszuege.csv");

      // Ein ausgeschlossenes Konto (möglich erst nach dem Storno) fehlt samt Auszug und Datei
      const fremd = await bank.createAccount(actor, { name: "Fremdkonto", iban: "DE02 1203 0000 0000 2020 51" });
      const storniert = await bank.auszugAnlegen(
        actor,
        { ...angaben, bankAccountId: fremd.id, transactionIds: [] },
        { bytes: new TextEncoder().encode("%PDF-1.7\nfremd\n%%EOF"), filename: "fremd.pdf" },
      );
      await bank.auszugFestschreiben(actor, storniert.id);
      await bank.auszugStornieren(actor, storniert.id);
      await bank.excludeAccount(actor, fremd.id);
      const danach: Uint8Array[] = [];
      for await (const chunk of exportYear(year)) danach.push(chunk);
      const ohne = unzipSync(Buffer.concat(danach));
      expect(new TextDecoder().decode(ohne["bank/kontoauszuege.csv"])).not.toContain(storniert.id);
      expect(Object.keys(ohne).filter((path) => path.includes(storniert.id))).toEqual([]);
      expect(Object.keys(ohne)).toContain(`bank/kontoauszuege/${id}/Auszug-Maerz.pdf`);
    } finally {
      await sql.end();
    }
  },
  60_000,
);
