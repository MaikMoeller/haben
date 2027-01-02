import { zipSync } from "fflate";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { json } from "./test-sevdesk-api.ts";

// Bei vorhandenen Kontakten nur leere Felder füllen, nichts verlieren (#4517), aus der unabhängigen Prüfung; alle Werte erfunden
describe.skipIf(!testDatabaseUrl)("Lexware Office: nur leere Felder (Postgres)", () => {
  const actor = "test-user";
  const ID = "00000000-0000-4000-8000-000000000001";
  let sql: postgres.Sql;
  let lexoffice: typeof import("./lexoffice.ts");
  let contacts: Record<string, unknown>[] = [];

  beforeAll(async () => {
    sql = await setupTestDb();
    lexoffice = await import("./lexoffice.ts");
    const { LexofficeClient } = await import("@haben/import");
    const fetchFn = (async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname.replace(/^\/v1/, "");
      if (path === "/profile") return json({ organizationId: "o", companyName: "Test" });
      if (path === "/posting-categories") return json([]);
      return json({ content: path === "/contacts" ? contacts : [], last: true });
    }) as typeof fetch;
    lexoffice.setLexofficeClientFactory((o) => new LexofficeClient({ ...o, fetch: fetchFn, minIntervalMs: 0, maxRetries: 0, sleep: async () => {} }));
    await lexoffice.saveApiKey(actor, "schluessel-1234567890-abcdefghij");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await sql`delete from contact_notes`;
    await sql`delete from contact_persons`;
    await sql`delete from contacts`;
  });

  const result = async () => {
    const latest = (await lexoffice.latestImport())!;
    expect(latest.error).toBeNull();
    return latest.progress.failed.map((f) => f.message);
  };
  async function run() {
    await lexoffice.startImport(actor, { wait: true });
    return result();
  }
  async function runBackup(contact: object) {
    const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    const bytes = zipSync({
      "manifest.json": encode({ format: "haben-lexware-web", version: 1, part: 1, createdAt: "2026-11-02T10:00:00.000Z" }),
      "kontakte.json": encode([contact]),
    });
    await lexoffice.startWebImport(actor, [{ name: "teil-01.zip", bytes }], { wait: true });
    return result();
  }
  const notes = async () => (await sql`select text from contact_notes order by text`).map((n) => n.text as string);
  const contact = async () => (await sql`select * from contacts`)[0]!;
  const lex = (emails: string[], extra: object = {}) => [{ id: ID, company: { name: "Amt" }, emailAddresses: { business: emails }, ...extra }];
  const FILLED = [
    { art: "email", zweck: "buchhaltung", wert: "eigene@amt.example" },
    { art: "telefon", zweck: "mobil", wert: "040 7" },
  ];

  it("Kontakt mit Kontaktwegen: ein ungültiger Wert aus Lexware Office steht in der Notiz", async () => {
    await sql`insert into contacts (name, lexoffice_id, email, telefon, kommunikation) values ('Amt', ${ID}, 'eigene@amt.example', '040 7', ${JSON.stringify(FILLED)}::text::jsonb)`;
    contacts = [{ id: ID, company: { name: "Amt" }, emailAddresses: { business: ["kaputt@"] }, phoneNumbers: { business: ["Zentrale 030 1 fragen"] } }];
    const seen = [...(await run()), ...(await notes())].join("\n");
    expect(seen).toContain("kaputt@");
    expect(seen).toContain("Zentrale 030 1 fragen");
  });

  it("Kontakt nur mit Text: ein ungültiger Wert steht in der Notiz und hält den Abruf nicht offen", async () => {
    await sql`insert into contacts (name, lexoffice_id, email) values ('Amt', ${ID}, 'eigene@amt.example')`;
    contacts = [{ id: ID, company: { name: "Amt" }, emailAddresses: { business: ["neu@amt.example", "kaputt@"] } }];
    for (const _ of [1, 2]) {
      expect(await run()).toEqual([]);
      expect((await notes()).join()).toContain("kaputt@");
    }
  });

  it("gleichnamiger Ansprechpartner ohne E-Mail: E-Mail und Telefon aus Lexware Office gehen nicht verloren", async () => {
    const [row] = await sql`insert into contacts (name, lexoffice_id) values ('Amt', ${ID}) returning id`;
    await sql`insert into contact_persons (contact_id, name, created_by) values (${row!.id as string}, 'Mia Muster', ${actor})`;
    contacts = [
      { id: ID, company: { name: "Amt", contactPersons: [{ firstName: "Mia", lastName: "Muster", emailAddress: "mia@amt.example", phoneNumber: "030 5" }] } },
    ];
    const failed = await run();
    const persons = await sql`select email, telefon from contact_persons`;
    const seen = JSON.stringify([failed, await notes(), [...persons]]);
    expect(seen).toContain("mia@amt.example");
    expect(seen).toContain("030 5");
  });

  it("in Haben geänderte E-Mail eines übernommenen Ansprechpartners: die alte kommt nicht als Notiz zurück", async () => {
    contacts = [{ id: ID, company: { name: "Amt", contactPersons: [{ firstName: "Mia", lastName: "Muster", emailAddress: "mia@amt.example" }] } }];
    await run();
    await sql`update contact_persons set email = 'neu@amt.example'`;
    await run();
    expect(await notes()).toEqual([]);
  });

  it("gefüllte Felder bleiben samt Zweck, auch Leitweg-ID und Lieferantennummer; ein leeres Telefon wird gefüllt", async () => {
    await sql`insert into contacts (name, lexoffice_id, email, kommunikation, leitweg_id, unsere_lieferantennummer)
      values ('Amt', ${ID}, 'eigene@amt.example', ${JSON.stringify(FILLED.slice(0, 1))}::text::jsonb, '991-01234-44', '7')`;
    contacts = [
      {
        id: ID,
        company: { name: "Amt" },
        emailAddresses: { business: ["EIGENE@amt.example", "neu@amt.example"] },
        phoneNumbers: { mobile: ["0170 1"] },
        xRechnung: { buyerReference: "04011000-1234512345-35", vendorNumberAtCustomer: "8" },
      },
    ];
    expect(await run()).toEqual([]);
    expect(await contact()).toMatchObject({
      email: "eigene@amt.example",
      telefon: "0170 1",
      leitweg_id: "991-01234-44",
      unsere_lieferantennummer: "7",
      kommunikation: [FILLED[0], { art: "telefon", zweck: "mobil", wert: "0170 1" }],
    });
    expect(await notes()).toEqual([
      "Leitweg-ID in Lexware Office: 04011000-1234512345-35\nUnsere Lieferantennummer in Lexware Office: 8",
      "Weitere E-Mail-Adresse: neu@amt.example",
    ]);
  });

  it("abweichende Leitweg-ID und Lieferantennummer gehen nicht verloren", async () => {
    await sql`insert into contacts (name, lexoffice_id, leitweg_id, unsere_lieferantennummer) values ('Amt', ${ID}, '991-01234-44', '7')`;
    contacts = [{ id: ID, company: { name: "Amt" }, xRechnung: { buyerReference: "04011000-1234512345-35", vendorNumberAtCustomer: "70123456" } }];
    const seen = [...(await run()), ...(await notes())].join("\n");
    expect(seen).toContain("04011000-1234512345-35");
    expect(seen).toContain("70123456");
  });

  it("ungültige Buchhaltungsadresse: der Zweck bleibt, wenn nur das Telefon dazukommt", async () => {
    const own = [{ art: "email", zweck: "buchhaltung", wert: "kaputt@" }];
    await sql`insert into contacts (name, lexoffice_id, email, kommunikation) values ('Amt', ${ID}, 'kaputt@', ${JSON.stringify(own)}::text::jsonb)`;
    contacts = [{ id: ID, company: { name: "Amt" }, phoneNumbers: { business: ["030 1"] } }];
    await run();
    expect((await contact()).kommunikation).toEqual([...own, { art: "telefon", zweck: "arbeit", wert: "030 1" }]);
  });

  it("API-Abruf, dann Sicherung, dann API-Abruf: nichts doppelt, nichts gekürzt", async () => {
    await sql`insert into contacts (name, lexoffice_id, email, telefon, kommunikation) values ('Amt', ${ID}, 'eigene@amt.example', '040 7', ${JSON.stringify(FILLED)}::text::jsonb)`;
    const [row] = await sql`select id from contacts`;
    await sql`insert into contact_persons (contact_id, name, created_by) values (${row!.id as string}, 'Eva Eigen', ${actor})`;
    contacts = [
      {
        id: ID,
        company: { name: "Amt", taxNumber: "12/345", contactPersons: [{ firstName: "Mia", lastName: "Muster", emailAddress: "mia@amt.example" }] },
        emailAddresses: { business: ["a@amt.example"], private: ["b@amt.example"] },
        phoneNumbers: { mobile: ["0170 1"], business: ["030 1"] },
        note: "Hinterhof",
      },
    ];
    await run();
    const first = await notes();
    expect(first).toHaveLength(2);
    await runBackup({
      id: ID,
      name: "Amt",
      contactType: "COMPANY",
      note: "Hinterhof",
      taxNumber: "12/345",
      contactPersons: [{ x: 1 }],
      emailAddresses: [
        { emailAddressType: "PRIVATE", emailAddress: "b@amt.example" },
        { emailAddressType: "BUSINESS", emailAddress: "a@amt.example" },
      ],
      phoneNumbers: [
        { phoneNumberType: "MOBILE", number: "0170 1" },
        { phoneNumberType: "BUSINESS", number: "030 1" },
      ],
    });
    expect(await notes()).toEqual(first);
    await run();
    expect(await notes()).toEqual(first);
    expect((await contact()).kommunikation).toEqual(FILLED);
  });

  it("ungültige Adresse aus altem Abruf in Haben berichtigt: die alte kommt nicht als Notiz zurück", async () => {
    await sql`insert into contacts (name, lexoffice_id, email) values ('Amt', ${ID}, 'info@amt')`;
    await sql`update contacts set email = 'info@amt.example', kommunikation = ${JSON.stringify([{ art: "email", zweck: "allgemein", wert: "info@amt.example" }])}::text::jsonb`;
    contacts = lex(["info@amt"]);
    expect(await run()).toEqual([]);
    expect(await notes()).toEqual([]);
  });

  it("ungültige Adresse steht noch am Kontakt: keine Notiz 'Weitere'", async () => {
    await sql`insert into contacts (name, lexoffice_id, email) values ('Amt', ${ID}, 'info@amt')`;
    contacts = lex(["info@amt"]);
    await run();
    expect((await contact()).email).toBe("info@amt");
    expect(await notes()).toEqual([]);
  });

  it("E-Mail in Haben geleert: ein weiterer Lauf füllt das Feld nicht mit dem Wert aus der Notiz", async () => {
    await sql`insert into contacts (name, lexoffice_id, email) values ('Amt', ${ID}, 'eigene@amt.example')`;
    contacts = lex(["neu@amt.example"]);
    await run();
    await sql`update contacts set email = '', kommunikation = '[]'::jsonb`;
    await run();
    expect((await contact()).email).toBe("");
  });

  it("Text mit mehreren Adressen, nur das Telefon kommt dazu: E-Mail bleibt", async () => {
    await sql`insert into contacts (name, lexoffice_id, email) values ('Amt', ${ID}, 'a@amt.example, b@amt.example')`;
    contacts = lex(["c@amt.example"], { phoneNumbers: { mobile: ["0170 1"] } });
    await run();
    expect(await contact()).toMatchObject({ email: "a@amt.example, b@amt.example", telefon: "0170 1" });
  });

  it("sieben gültige und eine ungültige, dreimal abgerufen: stabil", async () => {
    contacts = lex(["1@a.example", "2@a.example", "3@a.example", "4@a.example", "5@a.example", "6@a.example", "7@a.example", "kaputt@"]);
    await run();
    const [n, c] = [await notes(), (await contact()).email];
    expect(n.join()).toMatch(/kaputt@[\s\S]*6@a[\s\S]*7@a/);
    for (const _ of [1, 2]) {
      expect(await run()).toEqual([]);
      expect(await notes()).toEqual(n);
      expect((await contact()).email).toBe(c);
    }
  });

  it("Ansprechpartner geändert, gelöscht; übernommene Nummern geändert, geleert: nichts kommt zurück", async () => {
    contacts = [
      {
        id: ID,
        company: {
          name: "Amt",
          contactPersons: [
            { firstName: "Mia", lastName: "Muster", emailAddress: "mia@amt.example", phoneNumber: "030 5" },
            { lastName: "Ole", emailAddress: "ole@amt.example" },
          ],
        },
        emailAddresses: { business: ["a@amt.example", "b@amt.example"] },
        xRechnung: { buyerReference: "04011000-1234512345-35", vendorNumberAtCustomer: "8" },
      },
    ];
    await run();
    await sql`update contact_persons set telefon = '', email = 'x@amt.example' where name = 'Mia Muster'`;
    await sql`delete from contact_persons where name = 'Ole'`;
    await sql`update contacts set leitweg_id = '', unsere_lieferantennummer = '9', email = 'a@amt.example', kommunikation = ${JSON.stringify([{ art: "email", zweck: "allgemein", wert: "a@amt.example" }])}::text::jsonb`;
    await run();
    expect(await notes()).toEqual([]);
    expect(await contact()).toMatchObject({ leitweg_id: "", unsere_lieferantennummer: "9", email: "a@amt.example" });
    expect([...(await sql`select name, email, telefon from contact_persons`)]).toEqual([{ name: "Mia Muster", email: "x@amt.example", telefon: "" }]);
  });

  const kunde = (number: number) => ({ id: ID, roles: { customer: { number } }, company: { name: "Amt" } });

  it("gleichnamiger Kontakt ohne Kundennummer bekommt sie aus Lexware Office, auch aus der Sicherung", async () => {
    await sql`insert into contacts (name) values ('Amt')`;
    contacts = [kunde(10308)];
    expect(await run()).toEqual([]);
    expect(await contact()).toMatchObject({ lexoffice_id: ID, kundennummer: "10308" });
    await sql`delete from contacts`;
    await sql`insert into contacts (name) values ('Amt')`;
    expect(await runBackup({ id: ID, name: "Amt", contactType: "COMPANY", customer: true, customerNumber: 10308 })).toEqual([]);
    expect(await contact()).toMatchObject({ kundennummer: "10308" });
  });

  it("eine vorhandene Kundennummer bleibt, die aus Lexware Office steht in der Notiz", async () => {
    await sql`insert into contacts (name, kundennummer) values ('Amt', 'K-0007')`;
    contacts = [kunde(10308)];
    for (const _ of [1, 2]) {
      expect(await run()).toEqual([]);
      expect(await contact()).toMatchObject({ kundennummer: "K-0007" });
      expect(await notes()).toEqual(["Kundennummer in Lexware Office: 10308"]);
    }
  });

  it("trägt schon ein anderer Kontakt die Kundennummer, bleibt das Feld leer und der Abruf nennt ihn", async () => {
    await sql`insert into contacts (name, kundennummer) values ('Anderes Amt', '10308')`;
    await sql`insert into contacts (name) values ('Amt')`;
    contacts = [kunde(10308)];
    expect(await run()).toEqual(["Kontakt übernommen, ohne: Kundennummer „10308“: hat schon „Anderes Amt“"]);
    const [amt] = await sql`select kundennummer from contacts where name = 'Amt'`;
    expect(amt!.kundennummer).toBeNull();
    expect(await notes()).toEqual(["Kundennummer in Lexware Office: 10308"]);
  });

  it("eine in Haben geleerte Kundennummer bringt ein weiterer Abruf nicht zurück", async () => {
    contacts = [kunde(10308)];
    await run();
    await sql`update contacts set kundennummer = null`;
    await run();
    expect(await contact()).toMatchObject({ kundennummer: null });
    expect(await notes()).toEqual([]);
  });
});
