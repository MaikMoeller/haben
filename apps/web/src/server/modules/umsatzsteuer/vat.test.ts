import { EricGeprueftClient } from "../../test-eric.ts";
import { FakeElsterClient, type ElsterClient } from "@haben/elster";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { beimSendenBeendet } from "../elster/test-abbruch.ts";
import { klaeren } from "../finanzamt/test-klaeren.ts";

describe.skipIf(!testDatabaseUrl)("Voranmeldung (Postgres)", () => {
  let vat: typeof import("./vat.ts");
  let db: typeof import("../../db/index.ts");
  let crypto: typeof import("../../crypto.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const period = { year: 2026, month: 10 };

  beforeAll(async () => {
    sql = await setupTestDb();
    vat = await import("./vat.ts");
    db = await import("../../db/index.ts");
    crypto = await import("../../crypto.ts");
  });

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate vat_return_filings, vat_return_submissions, vat_returns, elster_certificates, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY')`;
    await db.db.insert(db.schema.elsterCertificates).values({
      filename: "test.pfx",
      ciphertext: crypto.encrypt(Buffer.from("pfx")),
    });
  });

  it("speichert einen Entwurf und rechnet Kz 83", async () => {
    const draft = await vat.saveDraft(actor, period, { kz81: 290_040, kz86: 0, kz66: 17_355 });
    expect(draft).toMatchObject({ kz81: 290_000, kz83: 37_745, status: "draft" });

    const again = await vat.saveDraft(actor, period, { kz81: 100_000, kz86: 0, kz66: 0 });
    expect(again.id).toBe(draft.id);
    expect(again.kz83).toBe(19_000);
  });

  it("protokolliert Änderungen mit Nutzer im Audit-Log", async () => {
    const draft = await vat.saveDraft(actor, period, { kz81: 100_000, kz86: 0, kz66: 0 });
    const rows = await sql`select actor, action from audit_log where row_id = ${draft.id} order by id`;
    expect(rows.map((r) => r.action)).toEqual(["INSERT"]);
    expect(rows[0]?.actor).toBe(actor);
  });

  it("Testübermittlung schreibt nicht fest", async () => {
    const draft = await vat.saveDraft(actor, period, { kz81: 100_000, kz86: 0, kz66: 0 });
    const result = await vat.submitReturn(actor, draft.id, new EricGeprueftClient(), { kind: "test", pin: "1234" });
    expect(result.ok).toBe(true);
    const [row] = await sql`select status, locked_at from vat_returns where id = ${draft.id}`;
    expect(row).toMatchObject({ status: "draft", locked_at: null });
    const submissions = await vat.submissionsFor([draft.id]);
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({ kind: "test", ok: true, hasPdf: true });
  });

  /** Wie ERiC: kein simulierter Client, damit die Echtübermittlung durchgeht */
  const liveClient = (): ElsterClient => {
    const fake = new EricGeprueftClient();
    return {
      validate: (xml) => fake.validate(xml),
      send: (...args) => fake.send(...args),
      fetchPostfach: (...args) => fake.fetchPostfach(...args),
    };
  };

  it("simulierter Client darf nicht echt übermitteln", async () => {
    const draft = await vat.saveDraft(actor, period, { kz81: 100_000, kz86: 0, kz66: 0 });
    await expect(vat.submitReturn(actor, draft.id, new EricGeprueftClient(), { kind: "send", pin: "1234", herstellerId: "12345" })).rejects.toThrow(
      /Ohne ERiC/,
    );
    const [row] = await sql`select status from vat_returns where id = ${draft.id}`;
    expect(row!.status).toBe("draft");
  });

  it("Echtübermittlung schreibt fest; danach sind Änderungen gesperrt", async () => {
    const draft = await vat.saveDraft(actor, period, { kz81: 100_000, kz86: 0, kz66: 0 });
    await expect(vat.submitReturn(actor, draft.id, liveClient(), { kind: "send", pin: "1234" })).rejects.toThrow(/Hersteller-ID/);

    const result = await vat.submitReturn(actor, draft.id, liveClient(), {
      kind: "send",
      pin: "1234",
      herstellerId: "12345",
    });
    expect(result.ok).toBe(true);
    const [row] = await sql`select status, locked_at, transfer_ticket from vat_returns where id = ${draft.id}`;
    expect(row?.status).toBe("sent");
    expect(row?.locked_at).not.toBeNull();
    expect(row?.transfer_ticket).toBe(result.transferTicket);

    await expect(sql`update vat_returns set kz81 = 0 where id = ${draft.id}`).rejects.toThrow(/festgeschrieben/);
    await expect(sql`delete from vat_returns where id = ${draft.id}`).rejects.toThrow(/festgeschrieben/);
    await expect(vat.saveDraft(actor, period, { kz81: 1, kz86: 0, kz66: 0 })).rejects.toThrow(/berichtigte/);
  });

  it("gleichzeitige Echtübermittlungen senden nur einmal", async () => {
    const draft = await vat.saveDraft(actor, period, { kz81: 100_000, kz86: 0, kz66: 0 });
    let sends = 0;
    const fake = new EricGeprueftClient();
    const counting: ElsterClient = {
      ...liveClient(),
      send: async (...args) => {
        sends++;
        await new Promise((resolve) => setTimeout(resolve, 50));
        return fake.send(...args);
      },
    };
    const options = { kind: "send" as const, pin: "1234", herstellerId: "12345" };
    const results = await Promise.allSettled([vat.submitReturn(actor, draft.id, counting, options), vat.submitReturn(actor, draft.id, counting, options)]);
    expect(sends).toBe(1);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(String((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toMatch(/bereits gesendet/);
  });

  it("eine geklärte Übermittlung schreibt die gesendeten Werte fest, auch wenn der Entwurf danach geändert wurde (#2941)", async () => {
    const draft = await vat.saveDraft(actor, period, { kz81: 100_000, kz86: 0, kz66: 500 });
    const options = { kind: "send" as const, pin: "1", herstellerId: "12345" };
    const { id, xml } = await beimSendenBeendet(sql, (client) => vat.submitReturn(actor, draft.id, client, options));
    await vat.saveDraft(actor, period, { kz81: 999_900, kz86: 0, kz66: 0 });

    const unklar = /\(Umsatzsteuer-Voranmeldung Oktober 2026\) angekommen ist, ist unklar/;
    await expect(vat.submitReturn(actor, draft.id, liveClient(), options)).rejects.toThrow(unklar);
    const { vermerkeAbgabe } = await import("./vermerk.ts");
    const vermerk = { filedOn: "2026-11-10", transferTicket: "et12345678", kz83: 0, file: { bytes: new Uint8Array(), filename: "p.pdf" } };
    await expect(vermerkeAbgabe(actor, draft.id, vermerk)).rejects.toThrow(unklar);

    await klaeren(id, "angekommen");
    const [auftrag] = await sql`select handed_over_at from elster_jobs where id = ${id}`;
    const [gesendet] = await vat.returnsForPeriod(period);
    expect(gesendet).toMatchObject({ kz81: 100_000, kz66: 500, kz83: 18_500, status: "sent", transferTicket: null, lockedAt: expect.any(Date) });
    // Der Tag der Abgabe ist der des Sendens, nicht der Klärung
    expect(gesendet!.sentAt).toEqual(new Date(auftrag!.handed_over_at));
    const [versuch] = await sql`select kind, ok, request_xml from vat_return_submissions where vat_return_id = ${draft.id}`;
    expect(versuch).toEqual({ kind: "send", ok: true, request_xml: xml });
    expect(await vat.createCorrection(actor, period)).toMatchObject({ berichtigt: true, correctsId: draft.id, kz81: 100_000 });
  });

  it("berichtigte Anmeldung übernimmt die Werte und trägt Kz 10", async () => {
    const draft = await vat.saveDraft(actor, period, { kz81: 100_000, kz86: 0, kz66: 500 });
    await vat.submitReturn(actor, draft.id, liveClient(), { kind: "send", pin: "1", herstellerId: "12345" });
    const correction = await vat.createCorrection(actor, period);
    expect(correction).toMatchObject({ berichtigt: true, correctsId: draft.id, kz81: 100_000, kz66: 500 });

    let xml = "";
    const spy: ElsterClient = {
      validate: async (body) => {
        xml = body;
        return new EricGeprueftClient().validate(body);
      },
      send: (...args) => new EricGeprueftClient().send(...args),
      fetchPostfach: (...args) => new EricGeprueftClient().fetchPostfach(...args),
    };
    await vat.submitReturn(actor, correction.id, spy, { kind: "validate", herstellerId: "12345" });
    expect(xml).toContain("<Kz10>1</Kz10>");
    expect(xml).toContain("<Steuernummer>9198011310010</Steuernummer>");
  });

  // #3144: Die Berichtigung nach § 15a rechnet Haben nicht; von Hand eingetragen zählt sie wie Vorsteuer, zurückzuzahlen mit Minus
  it("Kz 64 von Hand: rechnet Kz 83, geht mit Vorzeichen ins XML und in die berichtigte Anmeldung", async () => {
    const draft = await vat.saveDraft(actor, period, { kz81: 100_000, kz86: 0, kz66: 0, kz64: -22_250_00, reason: "§ 15a laut Steuerberatung" });
    expect(draft).toMatchObject({ kz64: -22_250_00, kz83: 19_000 + 22_250_00, source: "manuell" });
    // Berechnet bleibt Kz 64 bei 0
    expect(draft.computed).toMatchObject({ kz64: 0 });

    let xml = "";
    const live = liveClient();
    const spy: ElsterClient = {
      ...live,
      send: (body, ...rest) => {
        xml = body;
        return live.send(body, ...rest);
      },
    };
    await vat.submitReturn(actor, draft.id, spy, { kind: "send", pin: "1", herstellerId: "12345" });
    expect(xml).toContain("<Kz64>-22250.00</Kz64>");
    // Die Rechnung aus den Buchungen hat keine Kz 64; das ist keine Abweichung von der gesendeten
    const { gesendeteAbweichungen } = await import("./gesendet-pruefen.ts");
    expect((await gesendeteAbweichungen([2026])).filter((a) => a.feld === "Kz 64")).toEqual([]);

    const correction = await vat.createCorrection(actor, period);
    expect(correction).toMatchObject({ kz64: -22_250_00, kz83: 19_000 + 22_250_00 });
  });

  it("fehlgeschlagene Übermittlung wird protokolliert, Anmeldung bleibt Entwurf", async () => {
    const draft = await vat.saveDraft(actor, period, { kz81: 100_000, kz86: 0, kz66: 0 });
    const failing: ElsterClient = {
      validate: async () => ({ ok: false, code: 610301202, message: "Fehler", responseXml: "", serverResponseXml: "" }),
      send: async () => ({ ok: false, code: 610301202, message: "Fehler", responseXml: "", serverResponseXml: "" }),
      fetchPostfach: async () => ({ ok: false, code: 610301202, message: "Fehler", responseXml: "", serverResponseXml: "", bereitstellungen: [], dateien: [] }),
    };
    const result = await vat.submitReturn(actor, draft.id, failing, { kind: "send", pin: "1", herstellerId: "12345" });
    expect(result.ok).toBe(false);
    const [row] = await sql`select status from vat_returns where id = ${draft.id}`;
    expect(row?.status).toBe("draft");
    await expect(sql`delete from vat_return_submissions`).rejects.toThrow(/nur ergänzt/);
  });

  it("eine abgelehnte Prüfung nennt den Grund, auch im Verlauf", async () => {
    const draft = await vat.saveDraft(actor, period, { kz81: 100_000, kz86: 0, kz66: 0 });
    // Der simulierte Client lehnt eine Voranmeldung ohne Kz 83 ab; Haben setzt sie immer, deshalb fällt sie hier unterwegs weg
    const client = new FakeElsterClient();
    const ohneKz83: ElsterClient = { ...liveClient(), validate: (xml) => client.validate(xml.replace(/<Kz83>[^<]*<\/Kz83>/, "")) };
    const grund = { ok: false, code: 610001002, message: "Bitte machen Sie Angaben im Feld „Kz 83“." };
    expect(await vat.submitReturn(actor, draft.id, ohneKz83, { kind: "validate", herstellerId: "12345" })).toMatchObject(grund);
    expect(await vat.submissionsFor([draft.id])).toMatchObject([{ kind: "validate", ...grund }]);
  });

  it("verlangt vollständige Firmendaten", async () => {
    await sql`update company set steuernummer = ''`;
    const draft = await vat.saveDraft(actor, period, { kz81: 100_000, kz86: 0, kz66: 0 });
    await expect(vat.submitReturn(actor, draft.id, new EricGeprueftClient(), { kind: "validate" })).rejects.toThrow("In den Firmendaten fehlt Steuernummer.");
  });
});
