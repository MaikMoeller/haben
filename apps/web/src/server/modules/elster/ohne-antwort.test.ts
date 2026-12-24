import type { ElsterClient, ElsterResult } from "@haben/elster";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { UserError } from "../../errors.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { EricGeprueftClient } from "../../test-eric.ts";
import { klaeren, NACHWEIS } from "../finanzamt/test-klaeren.ts";

/*
 * Echtübermittlungen, nach denen der Server weiterläuft und trotzdem niemand erneut senden darf (#3825): ERiC endet ohne
 * Antwort, oder ELSTER hat die Daten und das Protokoll lässt sich nicht speichern. Beides an der Nachricht an das Finanzamt,
 * der einfachsten Abgabe, und an der Voranmeldung, die beim Senden festgeschrieben wird.
 */
describe.skipIf(!testDatabaseUrl)("Echtübermittlung ohne Antwort oder ohne Protokoll (Postgres)", () => {
  let sql: postgres.Sql;
  let elster: typeof import("./index.ts");
  let finanzamt: typeof import("../finanzamt/index.ts");
  let vat: typeof import("../umsatzsteuer/vat.ts");
  const actor = "test-user";
  const optionen = { kind: "send" as const, pin: "1", herstellerId: "12345" };
  const nachricht = { topic: "nachricht" as const, betreff: "Fristverlängerung", text: "Bitte um Verlängerung bis Ende Februar." };
  const TICKET = "eh3573sftqcw8m4iiw9b3f6g2o9u7avt";
  const ANGENOMMEN: Partial<ElsterResult> = { transferTicket: TICKET, responseXml: "<R/>", serverResponseXml: "<S/>", pdf: new Uint8Array([37, 80, 68, 70]) };
  const ZEITGRENZE = {
    ok: false,
    code: -1,
    message: "ERiC-Prozess nach 120 s abgebrochen (Zeitüberschreitung).",
    unklar: true,
    transferTicket: undefined,
  } as const;

  beforeAll(async () => {
    sql = await setupTestDb();
    elster = await import("./index.ts");
    finanzamt = await import("../finanzamt/index.ts");
    vat = await import("../umsatzsteuer/vat.ts");
    await sql`create function test_nicht_speichern() returns trigger language plpgsql as $$ begin raise exception 'Datenbank weg'; end $$`;
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate elster_jobs, elster_messages, vat_return_submissions, vat_returns, elster_certificates, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, email) values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY', 'max@example.com')`;
    const { encrypt } = await import("../../crypto.ts");
    await sql`insert into elster_certificates (filename, ciphertext) values ('test.pfx', ${encrypt(new Uint8Array([7, 7]))})`;
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Antwortet wie ERiC mit `antwort` und zählt, was wirklich hinging */
  function eric(antwort: Partial<ElsterResult>) {
    const fake = new EricGeprueftClient();
    const gesendet: string[] = [];
    const client: ElsterClient = {
      validate: (xml) => fake.validate(xml),
      fetchPostfach: (...args) => fake.fetchPostfach(...args),
      send: async (xml, ...args) => {
        gesendet.push(xml);
        return { ...(await fake.send(xml, ...args)), ...antwort };
      },
    };
    return { client, gesendet };
  }

  /** Sendet wie die Server-Funktion, als Auftrag, und wartet auf dessen Ende */
  async function senden(
    client: ElsterClient,
    arbeit: (client: ElsterClient) => Promise<unknown> = (c) => finanzamt.sendMessage(actor, nachricht, c, optionen),
  ) {
    const { auftrag } = await elster.starteAuftrag({ schluessel: "ohne-antwort", vorgang: "send", actor, arbeit: () => arbeit(client) });
    for (let stand = await elster.auftragStand(auftrag); ; stand = await elster.auftragStand(auftrag)) {
      if (stand.status !== "laeuft") return { id: auftrag, stand };
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  const offen = () => elster.unklareUebermittlung(elster.SPERRE.nachricht("nachricht"));
  const verlauf = () => sql`select kind, ok, code, message, transfer_ticket, request_xml from elster_messages order by created_at`;

  /** Lässt jedes Schreiben in `tabelle` scheitern, bis die zurückgegebene Funktion es wieder erlaubt */
  async function speichernScheitert(tabelle: "elster_messages" | "elster_jobs" | "vat_return_submissions", ereignis: "insert" | "update") {
    await sql.unsafe(`create trigger test_nicht_speichern before ${ereignis} on ${tabelle} for each row
      ${tabelle === "elster_jobs" ? "when (new.status <> 'running')" : ""} execute function test_nicht_speichern()`);
    return () => sql.unsafe(`drop trigger test_nicht_speichern on ${tabelle}`);
  }

  it("ERiC endet ohne Antwort: unklar mit dem Grund, kein Klick sendet erneut, im Verlauf steht noch nichts", async () => {
    const { client, gesendet } = eric(ZEITGRENZE);
    const { id, stand } = await senden(client);
    expect(stand).toEqual({
      status: "unklar",
      meldung:
        "Eine Bestätigung von ELSTER fehlt: ERiC-Prozess nach 120 s abgebrochen (Zeitüberschreitung). Ob ELSTER die Daten erhalten hat, ist unbekannt. Frag beim Empfänger nach, bevor du erneut sendest.",
    });
    expect(await offen()).toMatchObject({ id, grund: "ohne-bestaetigung", transferTicket: null });
    for (let klick = 0; klick < 2; klick++) {
      expect((await senden(client)).stand).toMatchObject({ status: "fehler", meldung: expect.stringContaining("angekommen ist, ist unklar") });
    }
    expect(gesendet).toHaveLength(1);
    expect(await verlauf()).toEqual([]);
  });

  it("nach der Zeitgrenze trägt „angekommen“ die Sendung nach, „nicht angekommen“ gibt sie frei", async () => {
    const { client, gesendet } = eric(ZEITGRENZE);
    await klaeren((await senden(client)).id, "nicht-angekommen");
    await klaeren((await senden(client)).id, "angekommen");
    expect(gesendet).toHaveLength(2);
    expect(await verlauf()).toMatchObject([
      { ok: false, code: -1, message: `Nicht angekommen: ${NACHWEIS}`, transfer_ticket: null, request_xml: gesendet[0] },
      { ok: true, code: 0, message: `Eingang bestätigt: ${NACHWEIS}`, transfer_ticket: null, request_xml: gesendet[1] },
    ]);
    expect(await offen()).toBeNull();
  });

  it("scheitert nur der Druck nach dem Senden, trägt „angekommen“ das Ticket aus der Antwort nach", async () => {
    const { client } = eric({ ok: false, code: 610501004, message: "Es wurde ein falscher Dateipfad angegeben.", unklar: true, transferTicket: TICKET });
    const { id } = await senden(client);
    expect(await offen()).toMatchObject({ grund: "ohne-bestaetigung", transferTicket: TICKET });
    await klaeren(id, "angekommen");
    expect(await verlauf()).toMatchObject([{ ok: true, transfer_ticket: TICKET }]);
  });

  it("lehnt ELSTER ab oder startet ERiC nicht, bleibt es ein Fehler, und erneutes Senden geht sofort", async () => {
    for (const antwort of [
      { ok: false, code: 610101210, message: "Fehler im Transferheader." },
      { ok: false, code: -1, message: "ERiC-Prozess konnte nicht gestartet werden: ENOENT" },
    ]) {
      const { client, gesendet } = eric(antwort);
      for (let klick = 0; klick < 2; klick++) {
        expect((await senden(client)).stand).toMatchObject({ status: "fertig", ergebnis: { ok: false, message: antwort.message } });
      }
      expect(gesendet).toHaveLength(2);
    }
    expect(await offen()).toBeNull();
    expect(await verlauf()).toHaveLength(4);
  });

  it("lässt sich das Protokoll nicht speichern, sperrt die Abgabe, und „angekommen“ trägt Ticket und Protokoll nach", async () => {
    const erlauben = await speichernScheitert("elster_messages", "insert");
    const { client, gesendet } = eric(ANGENOMMEN);
    try {
      const { id, stand } = await senden(client);
      expect(stand).toMatchObject({ status: "unklar", meldung: expect.stringContaining(`angenommen (Transferticket ${TICKET})`) });
      expect(await offen()).toMatchObject({ id, grund: "nicht-gespeichert", transferTicket: TICKET });
      expect((await senden(client)).stand).toMatchObject({
        status: "fehler",
        meldung: expect.stringMatching(/^ELSTER hat die Übermittlung vom .* angenommen/),
      });
      // Solange das Speichern scheitert, bleibt die Abgabe gesperrt, statt ihren Nachweis zu verlieren
      await expect(klaeren(id, "angekommen")).rejects.toThrow();
      await expect(klaeren(id, "nicht-angekommen")).rejects.toThrow("erneut gesendet wären sie doppelt");
      expect(await offen()).toMatchObject({ id, transferTicket: TICKET, nurNachtragen: true });
    } finally {
      await erlauben();
    }
    await klaeren((await offen())!.id, "angekommen", `Transferticket ${TICKET}`);
    expect(gesendet).toHaveLength(1);
    expect(await sql`select ok, code, message, transfer_ticket, request_xml, response_xml, server_response_xml from elster_messages`).toEqual([
      {
        ok: true,
        code: 0,
        message: `Eingang bestätigt: Transferticket ${TICKET}`,
        transfer_ticket: TICKET,
        request_xml: gesendet[0],
        response_xml: "<R/>",
        server_response_xml: "<S/>",
      },
    ]);
    expect(await offen()).toBeNull();
  });

  it("lässt sich der angenommene Stand nicht mehr entschlüsseln, bleibt „nicht angekommen“ der Ausweg", async () => {
    const erlauben = await speichernScheitert("elster_messages", "insert");
    const { id } = await senden(eric(ANGENOMMEN).client).finally(erlauben);
    await sql`update elster_jobs set ciphertext = '\\x00' where id = ${id}`;
    expect(await offen()).toMatchObject({ grund: "nicht-gespeichert", nurNachtragen: false });
    await klaeren(id, "nicht-angekommen");
    expect(await offen()).toBeNull();
  });

  it.each([
    ["Ergebnis", async () => ({ ok: true, message: "geprüft" }), { status: "fertig", ergebnis: { ok: true, message: "geprüft" } }],
    ["Fachfehler", () => Promise.reject(new UserError("Die Zertifikats-PIN fehlt.")), { status: "fehler", meldung: "Die Zertifikats-PIN fehlt." }],
  ])("%s, dessen Abschluss nicht gespeichert wurde, steht am Auftrag, sobald die Datenbank wieder da ist", async (_name, arbeit, erwartet) => {
    const erlauben = await speichernScheitert("elster_jobs", "update");
    const { auftrag } = await elster.starteAuftrag<unknown>({ schluessel: "abschluss", vorgang: "test", actor, arbeit });
    const stand = () => elster.auftragStand(auftrag);
    await expect
      .poll(() =>
        stand().then(
          () => "da",
          () => "weg",
        ),
      )
      .toBe("weg")
      .finally(erlauben);
    expect(await stand()).toEqual(erwartet);
  });

  it("steht das Protokoll schon und geht nur die Antwort der Datenbank verloren, ist nichts zu klären", async () => {
    const { withActor } = await import("../../db/actor.ts");
    const gateway = await import("./elster-gateway.ts");
    const { sendestandErledigt, sendestandSpeichern } = await import("./unklar.ts");
    const stand = { art: "nachricht" as const, xml: "<X/>", daten: nachricht };
    const result: ElsterResult = { ok: true, code: 0, message: "OK", responseXml: "<R/>", serverResponseXml: "<S/>", transferTicket: TICKET };
    const ende = await senden(eric(ANGENOMMEN).client, async () => {
      await sendestandSpeichern(actor, elster.SPERRE.nachricht("nachricht"), "Nachricht", stand);
      return gateway.protocolSubmission("send", result, stand, async () => {
        await withActor(actor, (tx) => sendestandErledigt(tx, result));
        throw new Error("Verbindung nach dem Commit weg");
      });
    });
    expect(ende.stand).toMatchObject({ status: "fertig", ergebnis: { ok: true, transferTicket: TICKET } });
    expect(await offen()).toBeNull();
    expect((await sql`select ciphertext from elster_jobs`)[0]).toEqual({ ciphertext: null });
  });

  it("ist die Datenbank auch beim Abschluss des Auftrags weg, kennt Haben Grund und Ticket trotzdem, sobald sie wieder da ist", async () => {
    const protokollErlauben = await speichernScheitert("elster_messages", "insert");
    const abschlussErlauben = await speichernScheitert("elster_jobs", "update");
    const { client, gesendet } = eric(ANGENOMMEN);
    try {
      await expect(senden(client)).rejects.toThrow();
      await expect(senden(client)).rejects.toThrow();
    } finally {
      await abschlussErlauben();
      await protokollErlauben();
    }
    expect(await offen()).toMatchObject({ grund: "nicht-gespeichert", transferTicket: TICKET });
    expect(gesendet).toHaveLength(1);
    await klaeren((await offen())!.id, "angekommen");
    expect(await verlauf()).toMatchObject([{ ok: true, transfer_ticket: TICKET }]);
  });

  it("Voranmeldung ohne Protokoll: „angekommen“ schreibt die gesendeten Werte fest, auch wenn der Entwurf inzwischen andere hat", async () => {
    const zeitraum = { year: 2026, month: 8 };
    const draft = await vat.saveDraft(actor, zeitraum, { kz81: 100_000, kz86: 0, kz66: 0 });
    const erlauben = await speichernScheitert("vat_return_submissions", "insert");
    const { client, gesendet } = eric(ANGENOMMEN);
    const abgeben = (c: ElsterClient) => vat.submitReturn(actor, draft.id, c, optionen);
    const { id, stand } = await senden(client, abgeben).finally(erlauben);
    expect(stand.status).toBe("unklar");
    expect((await sql`select status, locked_at from vat_returns`)[0]).toMatchObject({ status: "draft", locked_at: null });
    await vat.saveDraft(actor, zeitraum, { kz81: 200_000, kz86: 0, kz66: 0 });
    expect((await senden(client, abgeben)).stand).toMatchObject({ status: "fehler" });
    await klaeren(id, "angekommen");
    expect(gesendet).toHaveLength(1);
    const [zeile] =
      await sql`select r.status, r.kz81, s.transfer_ticket, s.request_xml, s.protocol_pdf from vat_returns r join vat_return_submissions s on s.vat_return_id = r.id`;
    expect(zeile).toEqual({ status: "sent", kz81: 100_000, transfer_ticket: TICKET, request_xml: gesendet[0], protocol_pdf: Buffer.from("%PDF") });
  });
});
