import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { ContactInput } from "./contact-input.ts";

/* Anrede am Kontakt (#3847), für {anrede} im Text des Belegs ohne gewählte Person. Alle Daten sind erfunden. */

const kunde: ContactInput = {
  kundennummer: "",
  name: "Mara Muster Fotografie",
  strasse: "Hauptstraße 1",
  plz: "72072",
  ort: "Tübingen",
  land: "DE",
  ustId: "",
  iban: "",
  leitwegId: "",
  defaultFormat: null,
};

describe.skipIf(!testDatabaseUrl)("Anrede am Kontakt (Postgres, #3847)", () => {
  let sql: Awaited<ReturnType<typeof setupTestDb>>;
  let contacts: typeof import("./contacts.ts");
  beforeAll(async () => {
    sql = await setupTestDb();
    contacts = await import("./contacts.ts");
  });
  afterAll(() => sql.end());

  // Formular, REST-API und Übernahme prüfen jede Eingabe mit contactSchema, bevor sie hier ankommt
  const geprueft = (anrede?: string) => contacts.contactSchema.parse(anrede === undefined ? kunde : { ...kunde, anrede });

  it("ist ohne Angabe leer, wird getrimmt gespeichert, bleibt ohne Angabe stehen und lässt sich leeren; jeder Stand steht als Version da", async () => {
    const { createContact, updateContact } = contacts;
    expect(await createContact("test", geprueft())).toMatchObject({ anrede: "" });
    const neu = await createContact("test", geprueft("  Sehr geehrte Frau Muster  "));
    expect(neu).toMatchObject({ anrede: "Sehr geehrte Frau Muster" });
    expect(await updateContact("test", neu.id, { ...geprueft(), ort: "Reutlingen" })).toMatchObject({ anrede: "Sehr geehrte Frau Muster" });
    expect(await updateContact("test", neu.id, geprueft(""))).toMatchObject({ anrede: "" });
    const versionen = await sql`select data ->> 'anrede' as anrede from contact_versions where contact_id = ${neu.id} order by version`;
    expect(versionen.map((v) => v.anrede)).toEqual(["Sehr geehrte Frau Muster", "Sehr geehrte Frau Muster", ""]);
  });

  it("hat höchstens 100 Zeichen, wie am Ansprechpartner", () => {
    expect(geprueft("x".repeat(100)).anrede).toBe("x".repeat(100));
    expect(() => geprueft("x".repeat(101))).toThrow(/Anrede: höchstens 100 Zeichen/);
  });
});
