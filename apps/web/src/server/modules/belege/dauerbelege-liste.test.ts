import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Liste der Dauerbelege (#3428): Miete, Versicherung und Leasing sind alle am Monatsersten fällig. Ohne festgelegte
 * Reihenfolge bei gleichem Termin kämen sie, wie Postgres sie gerade liest, und tauschten von Aufruf zu Aufruf die Plätze.
 */

const vertrag = () => ({ bytes: new TextEncoder().encode("%PDF-1.4\n% Vertrag\n%%EOF\n"), filename: "vertrag.pdf" });

const vorlage = (name: string, nextDate: string) => ({
  name,
  supplierName: "Hafen Immobilien GmbH",
  payment: "bank" as const,
  amounts: [{ category: "sonstiges" as const, taxRate: 1900 as const, net: 100_000, tax: 19_000 }],
  taxShown: true,
  recurrence: "P1M" as const,
  nextDate,
  endDate: null,
});

describe.skipIf(!testDatabaseUrl)("Liste der Dauerbelege (Postgres)", () => {
  let dauer: typeof import("./dauerbelege.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    dauer = await import("./dauerbelege.ts");
    await leeren(sql)`truncate document_amounts, documents, recurring_documents, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'ist', 'SKR03')`;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("listet Dauerbelege mit demselben Termin nach Namen, nicht in der Reihenfolge der Tabelle", async () => {
    // Weder in der erwarteten Reihenfolge angelegt noch in deren Umkehrung. Die Gruppierung je Vorlage ordnet die Zeilen
    // nach dem Hash ihrer zufälligen id; mit sechs am selben Termin träfe sie die erwartete Reihenfolge nur einmal in 720 Läufen
    for (const name of ["Versicherung", "Leasing", "Telefon", "Miete", "Strom", "Internet"]) {
      await dauer.createDauerbeleg(actor, vorlage(name, "2027-01-01"), vertrag());
    }
    await dauer.createDauerbeleg(actor, vorlage("Zuerst fällig", "2026-12-31"), vertrag());
    const namen = (await dauer.listDauerbelege()).map((d) => d.vorlage.name);
    expect(namen).toEqual(["Zuerst fällig", "Internet", "Leasing", "Miete", "Strom", "Telefon", "Versicherung"]);
  });

  it("listet Dauerbelege mit demselben Termin und Namen nach id", async () => {
    for (const _ of [1, 2, 3, 4]) await dauer.createDauerbeleg(actor, vorlage("Miete", "2027-02-01"), vertrag());
    const nachId = await sql`select id from recurring_documents where next_date = '2027-02-01' order by id`;
    const gelistet = (await dauer.listDauerbelege()).filter((d) => d.vorlage.nextDate === "2027-02-01").map((d) => d.vorlage.id);
    expect(gelistet).toEqual(nachId.map((r) => r.id));
  });

  it("listet beendete Dauerbelege nach den laufenden, auch mit früherem Termin", async () => {
    // Beenden lässt den nächsten Termin stehen; nach dem Termin allein stünde der beendete Altvertrag vorn
    const alt = await dauer.createDauerbeleg(actor, vorlage("Altvertrag", "2026-11-01"), vertrag());
    await dauer.setDauerbelegStatus(actor, alt.id, "beenden", "2026-10-15");
    await dauer.createDauerbeleg(actor, vorlage("Neuvertrag", "2027-03-01"), vertrag());
    const namen = (await dauer.listDauerbelege()).map((d) => d.vorlage.name).filter((n) => n === "Altvertrag" || n === "Neuvertrag");
    expect(namen).toEqual(["Neuvertrag", "Altvertrag"]);
  });

  it("listet pausierte Dauerbelege nach den laufenden und vor den beendeten", async () => {
    // Pausieren lässt den Termin stehen, die Liste zeigt dann „–“. Nach dem Termin allein stünde das pausierte Hosting
    // zwischen den laufenden, und ohne eigene Stufe für beendete käme das beendete Leasing mit dem frühesten Termin davor
    const hosting = await dauer.createDauerbeleg(actor, vorlage("Hosting", "2027-04-01"), vertrag());
    await dauer.setDauerbelegStatus(actor, hosting.id, "pausieren", "2026-12-18");
    const leasing = await dauer.createDauerbeleg(actor, vorlage("Leasing alt", "2027-03-15"), vertrag());
    await dauer.setDauerbelegStatus(actor, leasing.id, "beenden", "2026-12-18");
    await dauer.createDauerbeleg(actor, vorlage("Wartung", "2027-04-15"), vertrag());
    const namen = (await dauer.listDauerbelege()).map((d) => d.vorlage.name).filter((n) => ["Hosting", "Leasing alt", "Wartung"].includes(n));
    expect(namen).toEqual(["Wartung", "Hosting", "Leasing alt"]);
  });
});
