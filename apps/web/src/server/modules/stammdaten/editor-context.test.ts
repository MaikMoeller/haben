import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Editor-Daten je Rolle (Postgres)", () => {
  let sql: postgres.Sql;

  beforeAll(async () => {
    sql = await setupTestDb();
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("„vertrieb“ (#607) bekommt nur Kunden, ohne IBAN und Nummern aus der Buchhaltung", async () => {
    const { createContact } = await import("./contacts.ts");
    const { editorContext, kontaktFuerRolle } = await import("./editor-context.ts");
    const adresse = {
      strasse: "Weg 1",
      plz: "12345",
      ort: "Ort",
      land: "DE",
      email: "",
      ustId: "",
      iban: "",
      leitwegId: "",
      kundennummer: "",
      defaultFormat: null,
    };
    await createContact("test", { ...adresse, name: "Kunde", isCustomer: true, iban: "DE89370400440532013000" });
    await createContact("test", { ...adresse, name: "Lieferant", isCustomer: false, isSupplier: true });

    const inhaber = await editorContext("angebot", "draft");
    expect(inhaber.contacts.map((c) => c.name).sort()).toEqual(["Kunde", "Lieferant"]);
    const vertrieb = await editorContext("angebot", "draft", "vertrieb");
    expect(vertrieb.contacts.map((c) => [c.name, c.iban, c.bankverbindungen, c.debitorNr, c.kreditorNr])).toEqual([["Kunde", null, [], null, null]]);

    // Die Detailansichten von Rechnung und Angebot liefern den Kontakt über dieselbe Funktion
    const kontakt = {
      name: "Kunde",
      iban: "DE89370400440532013000",
      bankverbindungen: [{ iban: "DE89370400440532013000" }],
      debitorNr: 10_001,
      kreditorNr: 70_001,
    };
    expect(kontaktFuerRolle(kontakt, "vertrieb")).toEqual({ name: "Kunde", iban: null, bankverbindungen: [], debitorNr: null, kreditorNr: null });
    expect(kontaktFuerRolle(kontakt, "inhaber")).toEqual(kontakt);
  });
});
