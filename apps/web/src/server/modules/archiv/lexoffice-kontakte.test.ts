import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { json } from "./test-sevdesk-api.ts";

// #4517: Kontaktangaben aus Lexware Office, Felder nach developers.lexware.io (Contacts Endpoint); alle Werte erfunden
describe.skipIf(!testDatabaseUrl)("Lexware Office: Kontaktdaten (Postgres)", () => {
  const actor = "test-user";
  let sql: postgres.Sql;
  let lexoffice: typeof import("./lexoffice.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let contacts: Record<string, unknown>[] = [];

  const AMT = {
    id: "00000000-0000-4000-8000-000000000001",
    roles: { customer: { number: 10001 } },
    company: {
      name: "Stadt Beispiel",
      taxNumber: "12/345/67890",
      contactPersons: [
        { salutation: "Frau", firstName: "Mia", lastName: "Muster", primary: true, emailAddress: "mia@amt.example", phoneNumber: "030 5" },
        { salutation: "Herr", firstName: "Ole", lastName: "Probe", primary: false },
      ],
    },
    emailAddresses: { business: ["rechnung@amt.example"], other: ["info@amt.example"] },
    phoneNumbers: { business: ["030 1"], mobile: ["0170 1"], fax: ["030 99"] },
    xRechnung: { buyerReference: "04011000-1234512345-35", vendorNumberAtCustomer: "70123456" },
    note: "Nur vormittags",
  };

  beforeAll(async () => {
    sql = await setupTestDb();
    lexoffice = await import("./lexoffice.ts");
    stammdaten = await import("../stammdaten/index.ts");
    const { LexofficeClient } = await import("@haben/import");
    const fetchFn = (async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname.replace(/^\/v1/, "");
      if (path === "/profile") return json({ organizationId: "o", companyName: "Test" });
      if (path === "/posting-categories") return json([]);
      return json({ content: path === "/contacts" ? contacts : [], last: true });
    }) as typeof fetch;
    lexoffice.setLexofficeClientFactory((o) => new LexofficeClient({ ...o, fetch: fetchFn, minIntervalMs: 0, maxRetries: 0, sleep: async () => {} }));
    await lexoffice.saveApiKey(actor, "schluessel-1234567890-abcdefghij");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await sql`delete from contact_notes`;
    await sql`delete from contact_persons`;
    await sql`delete from contacts`;
    contacts = [AMT];
  });

  async function run() {
    await lexoffice.startImport(actor, { wait: true });
    const latest = (await lexoffice.latestImport())!;
    expect(latest.error).toBeNull();
    return latest.progress.failed.map((f) => `${f.number}: ${f.message}`);
  }
  const contact = async () => (await sql`select * from contacts`)[0]!;
  const ways = async () => ((await contact()).kommunikation as { art: string; zweck: string; wert: string }[]).map((w) => `${w.zweck} ${w.wert}`);
  const persons = () => sql`select name, email, telefon, is_default from contact_persons order by name`;
  const notes = async () => (await sql`select text, source from contact_notes`).map((n) => `${n.source}: ${n.text}`);

  it("übernimmt Kontaktwege, Ansprechpartner, Leitweg-ID, Lieferantennummer und Notiz mit Steuernummer", async () => {
    expect(await run()).toEqual([
      "10001: Rechnungen und Mahnungen gehen an rechnung@amt.example, info@amt.example. Passt das nicht, ändere am Kontakt den Zweck der Adressen.",
    ]);
    expect(await ways()).toEqual(["allgemein rechnung@amt.example", "allgemein info@amt.example", "arbeit 030 1", "mobil 0170 1", "fax 030 99"]);
    expect(await contact()).toMatchObject({
      email: "rechnung@amt.example, info@amt.example",
      telefon: "030 1",
      leitweg_id: "04011000-1234512345-35",
      unsere_lieferantennummer: "70123456",
    });
    expect([...(await persons())]).toEqual([
      { name: "Mia Muster", email: "mia@amt.example", telefon: "030 5", is_default: true },
      { name: "Ole Probe", email: "", telefon: "", is_default: false },
    ]);
    expect(await notes()).toEqual(["lexoffice: Nur vormittags\nSteuernummer: 12/345/67890"]);
  });

  it("ein weiterer Lauf legt nichts doppelt an und bringt nichts zurück, was in Haben geändert, geleert oder gelöscht wurde", async () => {
    await run();
    await sql`update contacts set leitweg_id = '', unsere_lieferantennummer = '9', email = 'neu@amt.example', telefon = '',
      kommunikation = '[{"art":"email","zweck":"buchhaltung","wert":"neu@amt.example"}]'`;
    await sql`update contact_persons set name = 'Mia Neu' where name = 'Mia Muster'`;
    await sql`delete from contact_persons where name = 'Ole Probe'`;
    await sql`delete from contact_notes`;
    expect(await run()).toEqual([]);
    expect(await ways()).toEqual(["buchhaltung neu@amt.example"]);
    expect(await contact()).toMatchObject({ leitweg_id: "", unsere_lieferantennummer: "9" });
    expect((await persons()).map((p) => p.name)).toEqual(["Mia Neu"]);
    expect(await notes()).toEqual([]);
  });

  it("ergänzt vorhandene Kontakte nur in leeren Feldern; was dort nicht hineinpasst, steht in der Notiz", async () => {
    await sql`insert into contacts (name, lexoffice_id, email) values ('Stadt Beispiel', ${AMT.id}, 'rechnung@amt.example')`;
    contacts = [
      AMT,
      { ...AMT, id: "00000000-0000-4000-8000-000000000002", roles: { customer: { number: 10002 } }, company: { ...AMT.company, name: "Kreis Beispiel" } },
    ];
    const [kreis] = await sql`insert into contacts (name, leitweg_id, telefon) values ('kreis beispiel', '991-01234-44', '040 7') returning id`;
    await stammdaten.createContactPerson(actor, kreis!.id as string, { name: "Eva Eigen", isDefault: true });
    await run();
    const rows = await sql`select name, leitweg_id, telefon, email from contacts order by name desc`;
    expect([...rows]).toEqual([
      { name: "Stadt Beispiel", leitweg_id: "04011000-1234512345-35", telefon: "030 1", email: "rechnung@amt.example" },
      { name: "kreis beispiel", leitweg_id: "991-01234-44", telefon: "040 7", email: "rechnung@amt.example, info@amt.example" },
    ]);
    // Die Kundennummer war an beiden leer (#3437)
    expect((await sql`select kundennummer from contacts order by name desc`).map((row) => row.kundennummer)).toEqual(["10001", "10002"]);
    const atKreis = await sql`select name from contact_persons where contact_id = ${kreis!.id as string}`;
    expect(atKreis.map((p) => p.name)).toEqual(["Eva Eigen"]);
    const tax = "lexoffice: Nur vormittags\nSteuernummer: 12/345/67890";
    const expected = [
      "lexoffice: Leitweg-ID in Lexware Office: 04011000-1234512345-35\nWeiterer Ansprechpartner: Mia Muster, mia@amt.example, 030 5\nWeiterer Ansprechpartner: Ole Probe",
      `${tax}\nWeitere E-Mail-Adresse: info@amt.example`,
      `${tax}\nWeitere Telefonnummer: 030 1\nWeitere Telefonnummer: 0170 1\nWeitere Telefonnummer: 030 99`,
    ].sort();
    expect((await notes()).sort()).toEqual(expected);
    await run();
    expect((await notes()).sort()).toEqual(expected);
  });

  it("ändert ein gefülltes Feld auch dann nicht, wenn darin eine ungültige Adresse steht", async () => {
    await sql`insert into contacts (name, lexoffice_id, email) values ('Stadt Beispiel', ${AMT.id}, 'eigene@amt.example, kaputt')`;
    await run();
    expect((await contact()).email).toBe("eigene@amt.example, kaputt");
  });

  it("schreibt Telefonnummern über fünf in die Notiz", async () => {
    const phoneNumbers = { business: ["030 1"], office: ["030 2"], mobile: ["030 3"], private: ["030 4"], fax: ["030 5"], other: ["030 6"] };
    contacts = [{ ...AMT, phoneNumbers }];
    expect((await run())[0]).toBe("10001: Kontakt übernommen, ohne: Telefonnummer „030 5“: höchstens 5 je Kontakt");
    expect((await ways()).slice(2)).toEqual(["arbeit 030 1", "arbeit 030 2", "mobil 030 3", "privat 030 4", "arbeit 030 6"]);
    expect(await notes()).toEqual(["lexoffice: Nur vormittags\nSteuernummer: 12/345/67890\nWeitere Telefonnummer: 030 5"]);
    await run();
    expect(await notes()).toHaveLength(1);
  });

  it("übernimmt gleichnamige Ansprechpartner einzeln, denselben Eintrag nur einmal", async () => {
    const max = { firstName: "Max", lastName: "Muster", primary: true, emailAddress: "max@a.example" };
    const contactPersons = [max, { ...max, primary: false, emailAddress: "max.junior@a.example" }, { ...max, primary: false }];
    contacts = [{ ...AMT, company: { ...AMT.company, contactPersons } }];
    const expected = [
      ["max.junior@a.example", false],
      ["max@a.example", true],
    ];
    await run();
    expect((await persons()).map((p) => [p.email, p.is_default]).sort()).toEqual(expected);
    await run();
    expect(await persons()).toHaveLength(2);
  });

  it("nennt den Ansprechpartner, an den neue Angebote eines vorhandenen Kontakts jetzt gehen", async () => {
    await sql`insert into contacts (name, lexoffice_id, email) values ('Stadt Beispiel', ${AMT.id}, 'rechnung@amt.example')`;
    contacts = [{ ...AMT, emailAddresses: { business: ["rechnung@amt.example"] } }];
    expect(await run()).toEqual([
      "10001: Angebote gehen an mia@amt.example statt an rechnung@amt.example. Passt das nicht, ändere am Kontakt den Zweck der Adressen oder den Ansprechpartner.",
    ]);
    expect(await run()).toEqual([]);
  });

  it("nennt ungültige Angaben und übernimmt den Rest, auch mit Nullbyte im Text", async () => {
    contacts = [
      {
        ...AMT,
        company: { ...AMT.company, contactPersons: [{ firstName: "Mia", lastName: "Muster", emailAddress: "keine-adresse", phoneNumber: "keine Nummer" }] },
        emailAddresses: { business: ["kaputt"] },
        xRechnung: { buyerReference: "Einkauf 9", vendorNumberAtCustomer: "7".repeat(41) },
        note: "Tor\u0000 2",
      },
    ];
    expect(await run()).toEqual([
      `10001: Kontakt übernommen, ohne: Unsere Lieferantennummer „${"7".repeat(41)}“: höchstens 40 Zeichen; E-Mail-Adresse „kaputt“: Keine gültige E-Mail-Adresse; ` +
        "E-Mail-Adresse „keine-adresse“ von Mia Muster; Telefonnummer „keine Nummer“ von Mia Muster",
    ]);
    expect([...(await persons())]).toEqual([{ name: "Mia Muster", email: "", telefon: "", is_default: false }]);
    expect((await notes()).sort()).toEqual([
      "lexoffice: Käuferreferenz: Einkauf 9\nWeiterer Ansprechpartner: Mia Muster, keine-adresse, keine Nummer",
      "lexoffice: Tor 2\nSteuernummer: 12/345/67890\nWeitere E-Mail-Adresse: kaputt",
    ]);
  });

  it("nennt Ansprechpartner und Bankverbindungen, die nur in der Sicherung stehen, solange sie in Haben fehlen", async () => {
    contacts = [{ id: AMT.id, company: { name: "Musterbau GmbH" }, unreadInBackup: ["personen", "bankverbindung"] }];
    const hint = (what: string) => `Kontakte: ${what} stehen in der Sicherung, Haben liest sie dort noch nicht. Trag sie von Hand nach bei: Musterbau GmbH`;
    expect(await run()).toEqual([hint("Ansprechpartner"), hint("Bankverbindungen")]);
    await stammdaten.createContactPerson(actor, (await contact()).id as string, { name: "Eva Eigen" });
    expect(await run()).toEqual([hint("Bankverbindungen")]);
  });
});
