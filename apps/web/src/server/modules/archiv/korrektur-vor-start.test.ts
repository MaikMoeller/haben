import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import {
  korrekturVorStartUmgebung,
  m,
  year,
  rechnungsdatum,
  korrekturdatum,
  actor,
  startInHaben,
  firma,
  datei,
  uebernehmen,
  integrity,
  webdesign,
} from "./test-korrektur-vor-start.ts";

describe.skipIf(!testDatabaseUrl)("Korrektur zu einer Rechnung vor dem Start im Archiv ablegen (Postgres, #2911)", () => {
  korrekturVorStartUmgebung();

  it("im alten Programm nicht bezahlt: nur im Archiv, nicht gebucht, der Eintrag unter „Zu übernehmen“ ist erledigt", async () => {
    await firma({ kontenrahmen: "SKR03", versteuerung: "soll" });
    const file = await datei();
    const [eintrag] = await m.sql`insert into inbox_outgoing (sha256, filename, mime_type, size, sender, subject, herkunft)
      values ('test-sha', 'SHOP-S-1042.pdf', 'application/pdf', ${file.bytes.byteLength}, 'Shop', 'Korrektur', 'api') returning id`;
    const buchungen = await m.sql`select count(*)::int as n from journal_entries`;
    await m.archiv.archiveKorrekturVorStart(actor, { number: "SHOP-S-1042", issueDate: korrekturdatum }, file, eintrag!.id);
    expect(await m.sql`select kind, year, filename, note from archive_files`).toEqual([
      {
        kind: "sonstiges",
        year,
        filename: "SHOP-S-1042.pdf",
        note: expect.stringMatching(
          /SHOP-S-1042 vom 08\.01\..*Rechnung SHOP-1042 vom 18\.12\..*dort nicht bezahlt; in Haben nicht gebucht\. Die Minderung der Umsatzsteuer gehört in die Voranmeldung Januar \d{4} \(Werte von Hand ändern\) und in die Umsatzsteuererklärung \d{4}\.$/,
        ),
      },
    ]);
    expect(await m.sql`select status from inbox_outgoing`).toEqual([{ status: "verworfen" }]);
    expect(await m.sql`select count(*)::int as n from invoices`).toEqual([{ n: 0 }]);
    expect(await m.sql`select count(*)::int as n from journal_entries`).toEqual(buchungen);
    // Was beim Übernehmen abgelehnt wird, legt Haben auch nicht ab
    await expect(
      m.archiv.archiveKorrekturVorStart(
        actor,
        { number: "SHOP-S-1042", issueDate: korrekturdatum },
        await datei({ corrects: { number: "SHOP-1042", issueDate: `${year}-01-02` } }),
        null,
      ),
    ).rejects.toThrow(/übernimm zuerst die Rechnung/);
    await integrity();
  }, 60_000);

  it("Soll, vierteljährliche Voranmeldung: die Notiz nennt das Quartal, ohne Voranmeldung nur die Erklärung", async () => {
    await firma({ kontenrahmen: "SKR04", versteuerung: "soll" });
    // Je Lauf eine andere Datei: Das Archiv hält jede Datei nur einmal
    const notiz = async (unitPrice: number) => {
      await m.archiv.archiveKorrekturVorStart(
        actor,
        { number: "SHOP-S-1042", issueDate: korrekturdatum },
        await datei({ lines: [{ ...webdesign, unitPrice }] }),
        null,
      );
      const [neu] = await m.sql`select note from archive_files order by uploaded_at desc limit 1`;
      return neu!.note as string;
    };
    await m.vat.saveFrequency(actor, { year, fromMonth: 1, frequency: "vierteljaehrlich" });
    expect(await notiz(29_90)).toMatch(/in die Voranmeldung 1\. Quartal \d{4} \(Werte von Hand ändern\)/);
    await m.vat.saveFrequency(actor, { year, fromMonth: 1, frequency: "keine" });
    expect(await notiz(19_90)).toMatch(/gehört in die Umsatzsteuererklärung \d{4}\.$/);
  }, 60_000);

  // Aus dem Review: Es gilt die Versteuerung im Jahr der Leistung der alten Rechnung (§ 17 UStG folgt ihr), nicht die heutige
  it.each([
    ["soll", "ist", /\(Werte von Hand ändern\)/],
    ["ist", "soll", /in Haben nicht gebucht\.$/],
  ] as const)(
    "Wechsel von %s zu %s: die Notiz folgt dem Jahr der Leistung",
    async (vorher, nachher, notiz) => {
      const vorjahr = year - 1;
      await firma({ kontenrahmen: "SKR03", versteuerung: vorher, startAm: `${vorjahr}-11-01` });
      await m.guard.saveCompany(actor, m.company.companySchema.parse({ ...(await m.company.loadCompany()), versteuerung: nachher }), `${year}-01-02`);
      const file = await datei({ leistung: [`${vorjahr}-10-01`, `${vorjahr}-10-15`], corrects: { number: "SHOP-1042", issueDate: `${vorjahr}-10-15` } });
      await m.archiv.archiveKorrekturVorStart(actor, { number: "SHOP-S-1042", issueDate: korrekturdatum }, file, null);
      const [abgelegt] = await m.sql`select note from archive_files`;
      expect(abgelegt!.note).toMatch(notiz);
    },
    60_000,
  );

  it("Soll, Rechnung nach § 19: die Notiz verlangt keine Minderung der Umsatzsteuer", async () => {
    await firma({ kontenrahmen: "SKR03", versteuerung: "soll", kleinunternehmerBis: true });
    const file = await datei({ kleinunternehmer: true, lines: [{ ...webdesign, unitPrice: 29_90, taxRate: 0 }] });
    await m.archiv.archiveKorrekturVorStart(actor, { number: "SHOP-S-1042", issueDate: korrekturdatum }, file, null);
    const [abgelegt] = await m.sql`select note from archive_files`;
    expect(abgelegt!.note).toMatch(/in Haben nicht gebucht\.$/);
  }, 60_000);

  // Aus der Sicherheitsprüfung: Ablegen nur, was beim Übernehmen auch ginge, und nie neben einer gebuchten Korrektur
  describe("Ablegen lehnt ab", () => {
    const ablegen = (file: Awaited<ReturnType<typeof datei>>, postfach: string | null = null) =>
      m.archiv.archiveKorrekturVorStart(actor, { number: "SHOP-S-1042", issueDate: korrekturdatum }, file, postfach);

    it("wenn ein zweites Fenster dieselbe Datei inzwischen gebucht und den Eintrag erledigt hat", async () => {
      const kunde = await firma({ kontenrahmen: "SKR03", versteuerung: "soll" });
      const file = await datei();
      const [eintrag] = await m.sql`insert into inbox_outgoing (sha256, filename, mime_type, size, sender, subject, herkunft)
        values ('test-sha', 'SHOP-S-1042.pdf', 'application/pdf', ${file.bytes.byteLength}, 'Shop', 'Korrektur', 'api') returning id`;
      const belege = await import("../belege/index.ts");
      await m.korrektur.adoptKorrekturVorStartFile(
        actor,
        { contactId: kunde, number: "SHOP-S-1042", issueDate: korrekturdatum, bezahlt: true },
        file,
        startInHaben,
        (tx, id) => belege.markOutgoingAdopted(actor, eintrag!.id, id, tx),
      );
      await expect(ablegen(file, eintrag!.id)).rejects.toThrow(/wartet nicht mehr|SHOP-S-1042 gibt es in Haben schon/);
      expect(await m.sql`select count(*)::int as n from archive_files`).toEqual([{ n: 0 }]);
    }, 60_000);

    it("wenn dieselbe Korrektur schon gebucht ist", async () => {
      const kunde = await firma({ kontenrahmen: "SKR03", versteuerung: "ist" });
      const file = await datei();
      await uebernehmen(kunde, file);
      await expect(ablegen(file)).rejects.toThrow(/SHOP-S-1042 gibt es in Haben schon/);
      expect(await m.sql`select count(*)::int as n from archive_files`).toEqual([{ n: 0 }]);
    }, 60_000);

    it("wie das Übernehmen, wenn die Rechnung schon in Haben liegt, etwa als offener Posten aus dem Umzug", async () => {
      const kunde = await firma({ kontenrahmen: "SKR04", versteuerung: "soll" });
      // Nur die Nummer zählt; ein festgeschriebener Kopf genügt dafür
      await m.sql`insert into invoices (kind, status, number, locked_at, issue_date, due_date)
        values ('rechnung', 'final', 'SHOP-1042', now(), ${rechnungsdatum}, ${rechnungsdatum})`;
      const file = await datei();
      await expect(ablegen(file)).rejects.toThrow(/Rechnung SHOP-1042 liegt schon in Haben/);
      await expect(uebernehmen(kunde, file)).rejects.toThrow(/Rechnung SHOP-1042 liegt schon in Haben/);
      expect(await m.sql`select count(*)::int as n from archive_files`).toEqual([{ n: 0 }]);
      const vorschlag = await m.foreign.foreignInvoiceProposal(file, null, startInHaben);
      expect(vorschlag.vorStart?.problem).toMatch(/liegt schon in Haben/);
    }, 60_000);

    it("eine E-Rechnung ohne PDF, und eine abgelehnte Datei bleibt nicht im Speicher", async () => {
      await firma({ kontenrahmen: "SKR03", versteuerung: "ist" });
      const pdf = await datei();
      const { extractEmbeddedXml } = await import("@haben/dokumente");
      const xml = new TextEncoder().encode((await extractEmbeddedXml(pdf.bytes))!.xml);
      await expect(ablegen({ bytes: xml, filename: "SHOP-S-1042.xml", mimeType: "application/xml" })).rejects.toThrow(/PDF/);
      const nachStart = await datei({ corrects: { number: "SHOP-1042", issueDate: `${year}-01-02` } });
      await expect(ablegen(nachStart)).rejects.toThrow(/übernimm zuerst die Rechnung/);
      const { loadFile, sha256Of } = await import("../../storage.ts");
      await expect(loadFile(sha256Of(nachStart.bytes))).rejects.toThrow();
      expect(await m.sql`select count(*)::int as n from archive_files`).toEqual([{ n: 0 }]);
    }, 60_000);
  });
});
