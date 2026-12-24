import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../test-db.ts";

/*
 * Migration 0582 (#484, Stufe 3-5): Abgaben der Anlage EÜR je Betrieb und die Steuerdaten des Betriebs. Ohne Betrieb (`betrieb_id` null) gelten die
 * Indizes für Erstabgabe und Vermerk wie vorher, mit Betrieb je Betrieb; null zählt als ein eigener Wert (NULLS NOT DISTINCT).
 */
describe.skipIf(!testDatabaseUrl)("Abgaben und Steuerdaten je Betrieb (Postgres, #484)", () => {
  let sql: postgres.Sql;
  let ber: string;
  let pv: string;

  beforeAll(async () => {
    sql = await setupTestDb();
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate annual_submissions, cost_centers, betriebe, company cascade`;
    const betrieb = async (name: string, fallback: boolean) =>
      (
        await sql<
          { id: string }[]
        >`insert into betriebe (name, einkunftsart, is_fallback, created_by) values (${name}, 'gewerbe', ${fallback}, 'test') returning id`
      )[0]!.id;
    ber = await betrieb("Beratung", true);
    pv = await betrieb("Photovoltaik", false);
  });

  /** Eine Zeile in annual_submissions; `betrieb` fehlt bei Abgaben ohne Betriebe */
  async function abgabe(kind: "send" | "vermerk", year: number, betrieb: string | null, extra: { ok?: boolean; correctsId?: string } = {}) {
    return sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test', true)`;
      const [row] = await tx<{ id: string }[]>`
        insert into annual_submissions (form, year, kind, ok, code, message, figures, request_xml, response_xml, server_response_xml, betrieb_id, corrects_id)
        values ('euer', ${year}, ${kind}, ${extra.ok ?? true}, 0, '', '{}', '', '', '', ${betrieb}, ${extra.correctsId ?? null}) returning id`;
      return row!.id;
    });
  }

  it("ohne Betrieb bleibt es bei einer Erstabgabe und einem Vermerk je Jahr", async () => {
    await abgabe("send", 2025, null);
    await expect(abgabe("send", 2025, null)).rejects.toMatchObject({ code: "23505", constraint_name: "annual_submissions_sent" });
    await abgabe("vermerk", 2025, null);
    await expect(abgabe("vermerk", 2025, null)).rejects.toMatchObject({ code: "23505", constraint_name: "annual_submissions_vermerk" });
    // Ein anderes Jahr und Fehlversuche stören nicht
    await abgabe("send", 2024, null);
    await abgabe("send", 2026, null, { ok: false });
    await abgabe("send", 2026, null, { ok: false });
  });

  it("mit Betrieben je Betrieb eine Erstabgabe und ein Vermerk", async () => {
    await abgabe("send", 2025, ber);
    await abgabe("send", 2025, pv);
    await expect(abgabe("send", 2025, pv)).rejects.toMatchObject({ code: "23505", constraint_name: "annual_submissions_sent" });
    await abgabe("vermerk", 2025, ber);
    await abgabe("vermerk", 2025, pv);
    await expect(abgabe("vermerk", 2025, ber)).rejects.toMatchObject({ code: "23505", constraint_name: "annual_submissions_vermerk" });
  });

  it("eine Abgabe ohne Betrieb und eine je Betrieb nebeneinander sind verschiedene Werte; die Berichtigung bleibt je ersetzter Abgabe eindeutig", async () => {
    const erste = await abgabe("send", 2025, ber);
    await abgabe("send", 2025, null);
    await abgabe("send", 2025, ber, { correctsId: erste });
    await expect(abgabe("send", 2025, ber, { correctsId: erste })).rejects.toMatchObject({ code: "23505", constraint_name: "annual_submissions_correction" });
  });

  it("verweist auf einen Betrieb", async () => {
    await expect(abgabe("send", 2025, "00000000-0000-4000-8000-000000000001")).rejects.toMatchObject({ code: "23503" });
  });

  it("speichert Steuernummer, Bundesland und W-IdNr eines Betriebs; Steuernummer und Bundesland nur zusammen, die W-IdNr im Muster mit Merkmal ab 00001", async () => {
    const setze = (werte: string) => sql.unsafe(`update betriebe set ${werte} where id = '${pv}'`);
    await setze(`steuernummer = '198/113/10010', bundesland = 'BY', w_idnr = 'DE123456789-00001'`);
    const [zeile] = await sql`select steuernummer, bundesland, w_idnr from betriebe where id = ${pv}`;
    expect(zeile).toEqual({ steuernummer: "198/113/10010", bundesland: "BY", w_idnr: "DE123456789-00001" });
    await expect(setze(`bundesland = null`)).rejects.toMatchObject({ code: "23514", constraint_name: "betriebe_steuernummer" });
    await setze(`steuernummer = null, bundesland = null`);
    await expect(setze(`steuernummer = '198/113/10010'`)).rejects.toMatchObject({ code: "23514", constraint_name: "betriebe_steuernummer" });
    for (const falsch of ["DE123456789-00000", "de123456789-00001", "DE12345678-00001", "DE123456789-0001", "DE123456789"]) {
      await expect(setze(`w_idnr = '${falsch}'`)).rejects.toMatchObject({ code: "23514", constraint_name: "betriebe_w_idnr" });
    }
  });
});
