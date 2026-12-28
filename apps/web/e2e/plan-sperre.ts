import type { test as Test } from "@playwright/test";
import type postgres from "postgres";
import { testClient } from "../src/server/test-db-client.ts";
import { databaseUrlFuer } from "./durchlaeufe.ts";

/*
 * Ein gespeicherter Plan steht mit seinem Rest in der Liquiditätsvorschau (#3933). Die Dateien von „mit-daten“ laufen
 * gleichzeitig gegen dieselbe Datenbank: Wer einen Plan anlegt, läuft deshalb „allein“, wer Zahlen der Vorschau über mehrere
 * Aufrufe vergleicht, „geteilt“ mit den anderen, die nur lesen. https://www.postgresql.org/docs/18/explicit-locking.html
 */
const SCHLUESSEL = 3933;

export function planSperre(test: typeof Test, art: "allein" | "geteilt") {
  const offen: { sql?: postgres.Sql } = {};
  test.beforeEach(async () => {
    offen.sql = testClient(databaseUrlFuer(), { max: 1 });
    await (art === "allein" ? offen.sql`select pg_advisory_lock(${SCHLUESSEL})` : offen.sql`select pg_advisory_lock_shared(${SCHLUESSEL})`);
  });
  // Mit der Verbindung endet die Sperre
  test.afterEach(async () => {
    await offen.sql?.end();
  });
}
