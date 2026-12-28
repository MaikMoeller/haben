import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * #1051: contactSearchFilter sucht die Ansprechpartner jetzt als eigene Abfrage von Ids (`inEinerVon`). Treffer
 * wie vorher: über Name und E-Mail einer Person, in der Kontaktliste auch über Telefon und PLZ, archivierte und die
 * falsche Rolle bleiben draußen. Alle Daten sind erfunden.
 */

describe.skipIf(!testDatabaseUrl)("Treffer der Kontaktsuche (#1051, Postgres)", () => {
  let sql: postgres.Sql;
  let persons: typeof import("./contact-persons.ts");
  let contacts: typeof import("./contacts.ts");
  let suche: typeof import("./contact-search.ts");
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    persons = await import("./contact-persons.ts");
    contacts = await import("./contacts.ts");
    suche = await import("./contact-search.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate invoices, quotes, contact_persons, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name) values (1, 'Testfirma')`;
    const rows = (await sql`insert into contacts (name, telefon, plz, is_customer, is_supplier, archived_at) values
        ('Nordwerk Software GmbH', '+49 40 777888', '20095', true, false, null),
        ('Rheinpixel GmbH', '', '50667', false, true, null),
        ('Altbestand KG', '', '10115', true, false, now())
      returning id, name`) as unknown as { id: string; name: string }[];
    const id = (name: string) => rows.find((r) => r.name === name)!.id;
    await persons.createContactPerson(actor, id("Nordwerk Software GmbH"), {
      name: "Mara Quellmann",
      email: "mara@nordwerk.example",
      telefon: "",
      funktion: "",
    });
    await persons.createContactPerson(actor, id("Rheinpixel GmbH"), {
      name: "Jonas Quellmann",
      email: "einkauf@rheinpixel.example",
      telefon: "",
      funktion: "",
    });
    await persons.createContactPerson(actor, id("Altbestand KG"), { name: "Erna Quellmann", email: "", telefon: "", funktion: "" });
  });

  const namen = (liste: { name: string }[]) => liste.map((k) => k.name).sort();

  it("findet in der Schnellsuche Kontakte über Name und E-Mail eines Ansprechpartners, ohne archivierte", async () => {
    expect(namen((await suche.searchContacts("Quellmann")).hits)).toEqual(["Nordwerk Software GmbH", "Rheinpixel GmbH"]);
    expect(namen((await suche.searchContacts("einkauf@rheinpixel")).hits)).toEqual(["Rheinpixel GmbH"]);
    expect(namen((await suche.searchContacts("Nordwerk")).hits)).toEqual(["Nordwerk Software GmbH"]);
  });

  it("findet Kontakte und Ansprechpartner ohne Punkt in der Vergleichsform, auch in der Kontaktliste (#3447)", async () => {
    const [neu] = await sql`insert into contacts (name, kundennummer, is_customer) values ('A.B.C. Energie GmbH', 'K-3447', true) returning id`;
    await sql`insert into contact_persons (contact_id, name, email, created_by) values (${neu!.id}, 'L.M. Ansprechpartner', 'lm@example.invalid', ${actor})`;
    for (const eingabe of ["ABC", "A.B.C."]) {
      expect(namen((await suche.searchContacts(eingabe)).hits), eingabe).toContain("A.B.C. Energie GmbH");
      expect(namen(await contacts.listContacts(false, undefined, eingabe)), eingabe).toContain("A.B.C. Energie GmbH");
    }
    // Ansprechpartner über die Vergleichsform seines Namens
    expect(namen((await suche.searchContacts("L.M.")).hits)).toContain("A.B.C. Energie GmbH");
    expect(namen(await contacts.listContacts(false, undefined, "L.M."))).toContain("A.B.C. Energie GmbH");
    // Gegenprobe: „ABD“ passt weder im Rohtext noch in der Vergleichsform
    expect((await suche.searchContacts("ABD")).hits).toEqual([]);
  });

  it("filtert die Kontaktliste über Ansprechpartner, Telefon und PLZ, mit Rolle und auf Wunsch mit archivierten", async () => {
    expect(namen(await contacts.listContacts(false, undefined, "Quellmann"))).toEqual(["Nordwerk Software GmbH", "Rheinpixel GmbH"]);
    expect(namen(await contacts.listContacts(true, undefined, "Quellmann"))).toEqual(["Altbestand KG", "Nordwerk Software GmbH", "Rheinpixel GmbH"]);
    expect(namen(await contacts.listContacts(true, "kunde", "Quellmann"))).toEqual(["Altbestand KG", "Nordwerk Software GmbH"]);
    expect(namen(await contacts.listContacts(false, "lieferant", "Quellmann"))).toEqual(["Rheinpixel GmbH"]);
    expect(namen(await contacts.listContacts(false, undefined, "777888"))).toEqual(["Nordwerk Software GmbH"]);
    expect(namen(await contacts.listContacts(false, undefined, "50667"))).toEqual(["Rheinpixel GmbH"]);
    // Telefon und PLZ nur in der Liste, nicht in der Schnellsuche
    expect((await suche.searchContacts("777888")).hits).toEqual([]);
  });

  it("findet Telefon und PLZ der Kontaktliste auch über die Vergleichsform (#3447)", async () => {
    await sql`insert into contacts (name, telefon, plz, is_customer, is_supplier) values
      ('Sternwarte GmbH', '+49 (0)40 987.654', '21073', true, false)`;
    // Telefon: mit Klammer, Leerzeichen und Punkt gespeichert, ohne Trennzeichen gesucht
    expect(namen(await contacts.listContacts(false, undefined, "987654"))).toEqual(["Sternwarte GmbH"]);
    // PLZ: mit Punkt gesucht, ohne gespeichert
    expect(namen(await contacts.listContacts(false, undefined, "21.073"))).toEqual(["Sternwarte GmbH"]);
    // Telefon bleibt außerhalb der Kontaktliste draußen
    expect((await suche.searchContacts("987654")).hits).toEqual([]);
  });

  it("findet Kontakte über die letzten Ziffern der bevorzugten und einer weiteren IBAN (#4337)", async () => {
    await sql`update contacts set iban = 'DE89370400440532013000',
      bankverbindungen = '[{"iban": "DE89370400440532013000", "bic": "", "kontoinhaber": "", "bezeichnung": "", "bevorzugt": true, "aktiv": true}, {"iban": "DE02120300000000202051", "bic": "", "kontoinhaber": "", "bezeichnung": "", "bevorzugt": false, "aktiv": true}]'::jsonb
      where name = 'Nordwerk Software GmbH'`;
    for (const ende of ["3000", "2051"]) {
      expect(namen((await suche.searchContacts(ende)).hits), ende).toEqual(["Nordwerk Software GmbH"]);
      expect(namen(await contacts.listContacts(false, undefined, ende)), ende).toEqual(["Nordwerk Software GmbH"]);
    }
    // Nur die bevorzugte IBAN, ohne Liste der Bankverbindungen
    await sql`update contacts set iban = 'DE75512108001245126199' where name = 'Rheinpixel GmbH'`;
    expect(namen((await suche.searchContacts("6199")).hits)).toEqual(["Rheinpixel GmbH"]);
    expect((await suche.searchContacts("4711")).hits).toEqual([]);
  });
});
