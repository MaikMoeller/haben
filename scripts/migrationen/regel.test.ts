import { describe, expect, it } from "vitest";
import { anhang, journal, schritte, sollbestand } from "./regel.ts";

const START = { tag: "0000_start", idx: 0, when: 100, breakpoints: true };
const TABELLE = { tag: "0001_tabelle", idx: 1, when: 200, breakpoints: true };

describe("Migrationsfolge", () => {
  it("verwirft eine übersprungene Nummer, ein manipuliertes Journal und rückläufige Zeitstempel", () => {
    const mit = (aenderung: Partial<typeof TABELLE>) => journal(() => JSON.stringify({ entries: [START, { ...TABELLE, ...aenderung }] }));
    expect(() => mit({ tag: "0002_tabelle" })).toThrow("Migrationsnummer");
    expect(() => mit({ when: 100 })).toThrow("Zeitstempel");
    expect(() => anhang([START], [{ ...START, when: 101 }], "")).toThrow("Bestehende Einträge");
  });

  it("verlangt zu jedem neuen Eintrag auch SQL und Snapshot mit dem richtigen Vorgänger", () => {
    expect(() => anhang([START], [START, TABELLE], "M\tapps/web/drizzle/meta/_journal.json\nA\tapps/web/drizzle/0001_tabelle.sql")).toThrow(
      "0001_snapshot.json",
    );
    const lesen = (pfad: string) => JSON.stringify({ id: pfad, prevId: "falsch", tables: {} });
    expect(() => schritte(lesen, START, [TABELLE])).toThrow("Falscher Vorgänger für 0001_tabelle");
  });
});

describe("Sollbestand nach einem Merge", () => {
  const bestand =
    (...namen: string[]) =>
    () =>
      JSON.stringify({ functions: namen.map((name) => ({ name })), triggers: [], defaults: [], sealedTables: [] });

  it("akzeptiert unabhängige Änderungen und erkennt verschwundene Funktionen", () => {
    const pruefen = sollbestand(bestand("alt"), bestand("alt", "bank"), bestand("belege"));
    pruefen(bestand("bank", "belege"));
    expect(() => pruefen(bestand("belege"))).toThrow("Funktion bank");
    expect(() => pruefen(bestand("bank", "belege", "alt"))).toThrow("Funktion alt");
  });

  it("stoppt vor dem Überschreiben derselben Triggerfunktion", () => {
    const mit = (sourceHash: string) => () =>
      JSON.stringify({ functions: [{ name: "public.haben_audit()", sourceHash }], triggers: [], defaults: [], sealedTables: [] });
    expect(() => sollbestand(mit("alt"), mit("main"), mit("pr"))).toThrow("Auf beiden Zweigen geändert: Funktion public.haben_audit()");
  });
});
