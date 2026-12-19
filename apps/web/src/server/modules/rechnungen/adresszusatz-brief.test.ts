import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Neuer Brief zu einem festgeschriebenen Beleg (Mahnung, Auftragsbestätigung, Lieferschein, Mail): withCurrentBuyer
 * nimmt Name und Anschrift des Kontakts von heute. Der Adresszusatz (#914) gehört zur Anschrift und kommt mit, sonst
 * mischte der Empfängerblock die neue Straße mit dem alten Zusatz. Daten erfunden.
 */
describe.skipIf(!testDatabaseUrl)("Adresszusatz im neuen Brief (Postgres, #914)", () => {
  let sql: postgres.Sql;
  let contacts: typeof import("../stammdaten/contacts.ts");
  let doc: typeof import("./invoice-document.ts");
  let db: typeof import("../../db/index.ts").db;
  const actor = "test-user";
  const input = (extra: Record<string, unknown> = {}) => ({
    kundennummer: "",
    name: "Nordwerk GmbH",
    strasse: "Hafenweg 3",
    plz: "20457",
    ort: "Hamburg",
    land: "DE",
    email: "buchhaltung@nordwerk.example",
    ustId: "",
    iban: "",
    leitwegId: "",
    defaultFormat: null,
    ...extra,
  });

  beforeAll(async () => {
    sql = await setupTestDb();
    contacts = await import("../stammdaten/contacts.ts");
    doc = await import("./invoice-document.ts");
    db = (await import("../../db/index.ts")).db;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate contact_versions, contacts cascade`;
  });

  const festgeschrieben = { name: "Nordwerk GmbH", adresszusatz: "Abteilung Einkauf", strasse: "Hafenweg 3", plz: "20457", ort: "Hamburg", land: "DE" };

  it("nimmt den heutigen Adresszusatz zur heutigen Straße", async () => {
    const { id } = await contacts.createContact(actor, input({ adresszusatz: "c/o Büro Süd", strasse: "Bergstraße 9", plz: "80331", ort: "München" }));
    const buyer = await doc.withCurrentBuyer(db, festgeschrieben, id);
    expect(buyer).toMatchObject({ strasse: "Bergstraße 9", adresszusatz: "c/o Büro Süd" });
  });

  it("lässt einen Zusatz weg, den der Kontakt heute nicht mehr hat", async () => {
    const { id } = await contacts.createContact(actor, input({ strasse: "Bergstraße 9", plz: "80331", ort: "München" }));
    const buyer = await doc.withCurrentBuyer(db, festgeschrieben, id);
    expect(buyer.strasse).toBe("Bergstraße 9");
    expect(buyer).not.toHaveProperty("adresszusatz");
  });
});

/*
 * Abweichende Postanschrift (#923), etwa eine Geschäftsanschrift mit „c/o …“: sellerFrom nimmt sie in den Absender jedes
 * Belegs, ohne Straße die Firmenanschrift; withCurrentSeller in einem neuen Brief die von heute. Daten erfunden.
 */
describe.skipIf(!testDatabaseUrl)("Abweichende Postanschrift im Absender (#923)", () => {
  let doc: typeof import("./invoice-document.ts");
  type Company = Parameters<typeof import("./invoice-document.ts").sellerFrom>[0];
  const firma = (extra: Partial<Company> = {}) =>
    ({
      name: "Erika Mustermann",
      strasse: "Lindenstraße 12",
      plz: "10969",
      ort: "Berlin",
      postanschriftAdresszusatz: "",
      postanschriftStrasse: "",
      postanschriftPlz: "",
      postanschriftOrt: "",
      email: "rechnung@mustermann.example",
      rechtsform: "einzelunternehmen",
      ...extra,
    }) as Company;

  beforeAll(async () => {
    doc = await import("./invoice-document.ts");
  }, 30_000);

  const geschaeftsanschrift = {
    postanschriftAdresszusatz: "c/o Musterbüro#12",
    postanschriftStrasse: "Hafenweg 3",
    postanschriftPlz: "20457",
    postanschriftOrt: "Hamburg",
  };

  it("steht im Absender statt der Firmenanschrift", () => {
    expect(doc.sellerFrom(firma(geschaeftsanschrift))).toMatchObject({
      name: "Erika Mustermann",
      adresszusatz: "c/o Musterbüro#12",
      strasse: "Hafenweg 3",
      plz: "20457",
      ort: "Hamburg",
    });
  });

  it("ohne Straße gilt die Firmenanschrift, ohne Zusatz fehlt das Feld", () => {
    expect(doc.sellerFrom(firma())).toMatchObject({ strasse: "Lindenstraße 12", plz: "10969", ort: "Berlin" });
    expect(doc.sellerFrom(firma())).not.toHaveProperty("adresszusatz");
    expect(doc.sellerFrom(firma({ postanschriftAdresszusatz: "c/o Musterbüro#12" }))).toMatchObject({
      adresszusatz: "c/o Musterbüro#12",
      strasse: "Lindenstraße 12",
    });
  });

  it("nimmt im neuen Brief die heutige abweichende Postanschrift und lässt einen alten Zusatz weg", () => {
    const damals = doc.sellerFrom(
      firma({ postanschriftAdresszusatz: "c/o Altbüro", postanschriftStrasse: "Altweg 1", postanschriftPlz: "20095", postanschriftOrt: "Hamburg" }),
    );
    expect(doc.withCurrentSeller(damals, firma(geschaeftsanschrift))).toMatchObject({
      adresszusatz: "c/o Musterbüro#12",
      strasse: "Hafenweg 3",
      plz: "20457",
    });
    const ohne = doc.withCurrentSeller(damals, firma({ strasse: "Bergstraße 9" }));
    expect(ohne).toMatchObject({ strasse: "Bergstraße 9", plz: "10969", ort: "Berlin" });
    expect(ohne).not.toHaveProperty("adresszusatz");
  });

  it("behält im neuen Brief das abweichende Ausstellerland des festgeschriebenen Belegs", () => {
    const damals = { ...doc.sellerFrom(firma()), land: "AT" };
    const aktuell = firma(geschaeftsanschrift);
    expect(doc.sellerFrom(aktuell).land).toBe("DE");
    expect(doc.withCurrentSeller(damals, aktuell)).toMatchObject({ strasse: "Hafenweg 3", plz: "20457", land: "AT" });
    expect(damals).toMatchObject({ strasse: "Lindenstraße 12", land: "AT" });
  });

  it("trägt die WEEE-Reg.-Nr. in den Absender, im neuen Brief die heutige", () => {
    expect(doc.sellerFrom(firma())).not.toHaveProperty("weeeNummer");
    const damals = doc.sellerFrom(firma({ weeeNummer: "DE 11111111" }));
    expect(damals.weeeNummer).toBe("DE 11111111");
    expect(doc.withCurrentSeller(damals, firma({ weeeNummer: "DE 12345678" })).weeeNummer).toBe("DE 12345678");
    expect(doc.withCurrentSeller(damals, firma())).not.toHaveProperty("weeeNummer");
  });
});
