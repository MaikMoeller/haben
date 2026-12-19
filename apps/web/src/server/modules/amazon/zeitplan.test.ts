import type postgres from "postgres";
import { germanDay } from "@haben/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { amazonReport } from "../bank/test-amazon-report.ts";
import { amazonApi } from "./test-amazon-api.ts";
import { addTage } from "./zeitplan-regeln.ts";

/*
 * Automatischer Amazon-Abruf (#2562) mit Postgres: Fälligkeit, Pause, Stand, Fehlerwiederholung und das vorzeitige
 * Ende. Die Tests teilen sich den Lauf im Speicher des Moduls und laufen deshalb nacheinander; der Zeitpunkt wird
 * übergeben, damit sie nicht von der Uhr des Rechners abhängen.
 */

describe.skipIf(!testDatabaseUrl)("Amazon-Zeitplan (Postgres)", () => {
  let amazon: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const api = amazonApi();
  const jetzt = new Date("2026-12-05T05:30:00Z");
  const report = (reportId: string, settlementId: string, order: string) => ({
    reportId,
    bytes: amazonReport({ settlementId, marketplace: "Amazon.de", order }),
    createdTime: "2026-11-01T10:00:00Z",
  });

  const stand = async () => {
    const [row] = await sql<{ last_check_at: string | Date | null; last_error: string | null; unvollstaendig: boolean }[]>`
      select last_check_at, last_error, unvollstaendig from amazon_sp_connections`;
    return row;
  };

  beforeAll(async () => {
    sql = await setupTestDb();
    amazon = await import("./index.ts");
    bank = await import("../bank/index.ts");
    amazon.setAmazonSpClientFactory(api.factory);
    await amazon.saveAmazonSpConnection(actor, { clientId: "amzn1.application-oa2-client.x1", clientSecret: "geheim", refreshToken: "Atzr|token" });
    await bank.createProviderAccount(actor, { name: "Amazon.de", provider: "amazon", marketplace: "Amazon.de" });
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await amazon.amazonLaufBeendet();
    api.stand.reports = [];
    api.stand.downloads.length = 0;
    api.stand.status = 200;
    api.stand.drossel = Infinity;
    api.stand.drosselListe = 0;
    api.stand.haengt = null;
    api.stand.haengende = 0;
    api.stand.anfrageZeitMs = undefined;
    await sql`update amazon_sp_connections
      set last_check_at = null, last_error = null, unvollstaendig = false,
          pruef_intervall = 'taeglich', pruef_stunde = 6, aktiv = true`;
  });

  it("speichert den Zeitplan und liest ihn zurück", async () => {
    await amazon.saveAmazonZeitplan(actor, { intervall: "woechentlich", stunde: 7, aktiv: true });
    expect(await amazon.amazonSpSummary()).toMatchObject({
      pruefIntervall: "woechentlich",
      pruefStunde: 7,
      aktiv: true,
    });
    await expect(amazon.saveAmazonZeitplan(actor, { intervall: "monatlich" as never, stunde: 6, aktiv: false })).rejects.toThrow();
  });

  it("prüft nicht, solange der Zeitplan aus ist", async () => {
    await sql`update amazon_sp_connections set aktiv = false`;
    api.stand.reports = [report("R-Z0", "S-Z0", "302-70")];
    expect(await amazon.runDueAmazonAbruf(jetzt)).toMatchObject({ geprueft: false });
    expect(api.stand.downloads).toEqual([]);
  });

  it("prüft nicht, wenn die letzte Prüfung schon heute war", async () => {
    await sql`update amazon_sp_connections set last_check_at = ${jetzt.toISOString()}`;
    api.stand.reports = [report("R-Z0", "S-Z0", "302-70")];
    expect(await amazon.runDueAmazonAbruf(jetzt)).toMatchObject({ geprueft: false });
    expect(api.stand.downloads).toEqual([]);
  });

  it("prüft fällig, übernimmt den Report und schreibt den Stand unter system:amazonabruf", async () => {
    api.stand.reports = [report("R-Z1", "S-Z1", "302-71")];
    const e = await amazon.runDueAmazonAbruf(jetzt);
    expect(e).toMatchObject({ geprueft: true, uebernommen: 1, fehler: [], abbruch: null });
    expect(api.stand.downloads).toEqual(["R-Z1"]);
    expect(await stand()).toMatchObject({ last_error: null, unvollstaendig: false });
    expect((await stand())?.last_check_at).not.toBeNull();
    const [audit] = await sql<{ actor: string }[]>`
      select actor from audit_log where table_name = 'amazon_settlement_reports' order by id desc limit 1`;
    expect(audit?.actor).toBe("system:amazonabruf");
  });

  it("meldet einen Fehler und versucht es nach einem Tag erneut", async () => {
    api.stand.status = 400;
    const e = await amazon.runDueAmazonAbruf(jetzt);
    expect(e.geprueft).toBe(true);
    expect(e.fehler).toHaveLength(1);
    expect(e.fehler[0]).toMatch(/Amazon|Refresh-Token|invalid_grant/);
    const nachFehler = await stand();
    expect(nachFehler?.last_error).not.toBeNull();

    api.stand.status = 200;
    const eineStunde = new Date(new Date(nachFehler!.last_check_at!).getTime() + 60 * 60 * 1000);
    expect(await amazon.runDueAmazonAbruf(eineStunde)).toMatchObject({ geprueft: false });
    const einTag = new Date(new Date(nachFehler!.last_check_at!).getTime() + 24 * 60 * 60 * 1000);
    expect(await amazon.runDueAmazonAbruf(einTag)).toMatchObject({ geprueft: true, fehler: [] });
    expect((await stand())?.last_error).toBeNull();
  });

  it("macht nach einem Zeitlimit beim nächsten Lauf weiter", async () => {
    api.stand.haengt = "liste";
    const e = await amazon.runDueAmazonAbruf(jetzt, { maxDauerMs: 1 });
    expect(e).toMatchObject({ geprueft: true, abbruch: "zeitlimit" });
    expect(await stand()).toMatchObject({ unvollstaendig: true });

    api.stand.haengt = null;
    expect(await amazon.runDueAmazonAbruf(new Date(jetzt.getTime() + 60 * 60 * 1000))).toMatchObject({ geprueft: true });
    expect(await stand()).toMatchObject({ unvollstaendig: false });
  });

  it("versucht es bei einem Zugangsfehler beim Download erst nach einem Tag erneut", async () => {
    api.stand.reports = [report("R-Z4", "S-Z4", "302-74")];
    api.stand.haengt = "download";
    api.stand.anfrageZeitMs = 1;
    const e = await amazon.runDueAmazonAbruf(jetzt);
    expect(e).toMatchObject({ geprueft: true, abbruch: null, nichtGeprueft: 1 });
    expect(e.fehler).toHaveLength(1);
    const nachFehler = await stand();
    expect(nachFehler).toMatchObject({ unvollstaendig: false });
    expect(nachFehler?.last_error).not.toBeNull();
    const eineStunde = new Date(new Date(nachFehler!.last_check_at!).getTime() + 60 * 60 * 1000);
    expect(await amazon.runDueAmazonAbruf(eineStunde)).toMatchObject({ geprueft: false });
  });

  it("ein Abruf von Hand zählt als Prüfung für den nächsten Termin", async () => {
    api.stand.reports = [report("R-Z2", "S-Z2", "302-72")];
    amazon.amazonLaufStarten(actor);
    await amazon.amazonLaufBeendet();
    const nachLauf = await stand();
    expect(nachLauf?.last_check_at).not.toBeNull();
    expect(nachLauf?.last_error).toBeNull();
    expect(await amazon.runDueAmazonAbruf(new Date(new Date(nachLauf!.last_check_at!).getTime() + 60_000))).toMatchObject({ geprueft: false });
  });

  it("prüft nicht, wenn kein aktives Amazon-Konto existiert", async () => {
    // Ohne Konto lädt der Lauf die Reports nur, um „kein Konto“ zu melden; der nächste Lauf holt sie nach dem Anlegen.
    // Ausschließen ist für Zahlungsdienstleister gesperrt (Trigger); der Zustand entsteht nur mit Bestandsdaten.
    const ausschliessen = (wert: Date | null) =>
      sql.begin(async (tx) => {
        await tx`set local session_replication_role = replica`;
        await tx`update bank_accounts set excluded_at = ${wert?.toISOString() ?? null} where provider = 'amazon'`;
      });
    await ausschliessen(new Date());
    try {
      api.stand.reports = [report("R-Z5", "S-Z5", "302-75")];
      expect(await amazon.runDueAmazonAbruf(jetzt)).toMatchObject({ geprueft: false });
      expect(api.stand.downloads).toEqual([]);
      expect((await stand())?.last_check_at).toBeNull();
    } finally {
      await ausschliessen(null);
    }
  });

  it("prüft nicht, wenn das Amazon-Konto stillgelegt ist (#2899)", async () => {
    await sql`update bank_accounts set closed_on = '2099-12-31' where provider = 'amazon'`;
    try {
      api.stand.reports = [report("R-Z6", "S-Z6", "302-76")];
      expect(await amazon.runDueAmazonAbruf(jetzt)).toMatchObject({ geprueft: false });
      expect(api.stand.downloads).toEqual([]);
    } finally {
      await sql`update bank_accounts set closed_on = null where provider = 'amazon'`;
    }
  });

  it("lässt die Meldung „Keine neuen Abrechnungen“ beim Lauf des Zeitplans weg, von Hand bleibt sie", async () => {
    expect(await amazon.runDueAmazonAbruf(jetzt)).toMatchObject({ geprueft: true, uebernommen: 0 });
    expect(amazon.amazonLaufStand()?.meldungen).toEqual([]);

    amazon.amazonLaufStarten(actor);
    await amazon.amazonLaufBeendet();
    expect(amazon.amazonLaufStand()?.meldungen).toEqual([{ tone: "ok", text: "Keine neuen Abrechnungen bei Amazon." }]);
  });

  it("nennt den nächsten Termin aus dem gespeicherten Zeitplan", async () => {
    const gestern = addTage(germanDay(new Date()), -1);
    await sql`update amazon_sp_connections
      set pruef_intervall = 'woechentlich', pruef_stunde = 7, last_check_at = ${`${gestern}T12:00:00+01:00`},
          last_error = null, unvollstaendig = false`;
    expect(await amazon.amazonSpSummary()).toMatchObject({
      naechstePruefung: { tag: addTage(germanDay(new Date()), 6), stunde: 7 },
    });
  });

  it("prüft ohne Zugang nicht", async () => {
    await amazon.deleteAmazonSpConnection(actor);
    api.stand.reports = [report("R-Z3", "S-Z3", "302-73")];
    expect(await amazon.runDueAmazonAbruf(jetzt)).toMatchObject({ geprueft: false });
    expect(api.stand.downloads).toEqual([]);
  });
});
