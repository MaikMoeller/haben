import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeElsterClient, type ElsterClient } from "@haben/elster";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { beimSendenBeendet } from "./test-abbruch.ts";
import { klaeren, NACHWEIS } from "../finanzamt/test-klaeren.ts";

/*
 * Klärung einer unklaren Übermittlung (#2941) an der Nachricht an das Finanzamt, der einfachsten Abgabe. Was die Klärung bei
 * den übrigen festschreibt, steht in deren Tests.
 */
describe.skipIf(!testDatabaseUrl)("Unklare ELSTER-Übermittlung klären (Postgres)", () => {
  let sql: postgres.Sql;
  let elster: typeof import("./index.ts");
  let finanzamt: typeof import("../finanzamt/index.ts");
  let actorDb: typeof import("../../db/actor.ts");
  const actor = "test-user";
  const nachricht = { topic: "nachricht" as const, betreff: "Fristverlängerung", text: "Bitte um Verlängerung bis Ende Februar." };
  const sperre = () => elster.SPERRE.nachricht("nachricht");

  beforeAll(async () => {
    sql = await setupTestDb();
    elster = await import("./index.ts");
    finanzamt = await import("../finanzamt/index.ts");
    actorDb = await import("../../db/actor.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate elster_jobs, elster_messages, elster_certificates, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, email) values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY', 'max@example.com')`;
    const { encrypt } = await import("../../crypto.ts");
    await sql`insert into elster_certificates (filename, ciphertext) values ('test.pfx', ${encrypt(new Uint8Array([7, 7]))})`;
  });

  const abbrechen = () => beimSendenBeendet(sql, (client) => senden(client));
  const senden = (client: ElsterClient, kind: "validate" | "test" | "send" = "send") =>
    finanzamt.sendMessage(actor, nachricht, client, { kind, pin: "geheime-pin", herstellerId: "12345" });

  /** Zählt, was wirklich an ERiC ging */
  function zaehlend() {
    const fake = new FakeElsterClient();
    const gesendet: string[] = [];
    const client: ElsterClient = {
      validate: (xml) => fake.validate(xml),
      fetchPostfach: (...args) => fake.fetchPostfach(...args),
      send: (xml, ...args) => {
        gesendet.push(xml);
        return fake.send(xml, ...args);
      },
    };
    return { client, gesendet };
  }

  const auftragZeile = async (id: string) => (await sql`select * from elster_jobs where id = ${id}`)[0]!;

  it("bis zur Klärung sendet nichts echt, auch beim wiederholten Versuch; Prüfen, Testen und andere Themen gehen", async () => {
    const { id } = await abbrechen();
    expect(await elster.auftragStand(id)).toMatchObject({ status: "unklar" });
    const { client, gesendet } = zaehlend();
    for (let versuch = 0; versuch < 2; versuch++) await expect(senden(client)).rejects.toThrow(/Nachricht „Fristverlängerung“\) angekommen ist, ist unklar/);
    expect(gesendet).toEqual([]);
    expect((await senden(client, "validate")).ok).toBe(true);
    expect((await senden(client, "test")).ok).toBe(true);
    expect(await elster.unklareUebermittlung(sperre())).toMatchObject({ id, titel: "Nachricht „Fristverlängerung“", am: expect.any(Date) });
    await elster.underSendLock(elster.SPERRE.nachricht("bankverbindung"), "send", async () => {});
  });

  it("„angekommen“ hält die Sendung mit dem XML von damals fest, ohne zu senden, und gibt das Thema wieder frei", async () => {
    const { id, xml } = await abbrechen();
    await elster.unklareUebermittlung(sperre());
    await klaeren(id, "angekommen");
    const rows = await sql`select kind, ok, betreff, text, transfer_ticket, request_xml, message from elster_messages`;
    expect(rows).toEqual([
      {
        kind: "send",
        ok: true,
        betreff: nachricht.betreff,
        text: nachricht.text,
        transfer_ticket: null,
        request_xml: xml,
        message: `Eingang bestätigt: ${NACHWEIS}`,
      },
    ]);
    expect(await elster.unklareUebermittlung(sperre())).toBeNull();
    const { client, gesendet } = zaehlend();
    expect((await senden(client)).ok).toBe(true);
    expect(gesendet).toHaveLength(1);
  });

  it("„nicht angekommen“ steht als Fehler mit dem XML von damals im Verlauf und gibt das Senden frei", async () => {
    const { id, xml } = await abbrechen();
    await elster.unklareUebermittlung(sperre());
    await klaeren(id, "nicht-angekommen");
    expect(await sql`select kind, ok, request_xml, message from elster_messages`).toEqual([
      { kind: "send", ok: false, request_xml: xml, message: `Nicht angekommen: ${NACHWEIS}` },
    ]);
    const { client, gesendet } = zaehlend();
    expect((await senden(client)).ok).toBe(true);
    expect(gesendet).toHaveLength(1);
  });

  it("beide Antworten stehen mit Nutzer, Zeit und Nachweis im Änderungsprotokoll", async () => {
    for (const [ergebnis, wert] of [
      ["angekommen", "received"],
      ["nicht-angekommen", "not_received"],
    ] as const) {
      const { id } = await abbrechen();
      await elster.unklareUebermittlung(sperre());
      await klaeren(id, ergebnis);
      const [eintrag] =
        await sql`select actor, new_value from audit_log where table_name = 'elster_jobs' and new_value ->> 'id' = ${id} order by seq desc limit 1`;
      expect(eintrag!.actor).toBe(actor);
      expect(eintrag!.new_value).toMatchObject({ clarification: wert, clarification_note: NACHWEIS, acknowledged_at: expect.any(String) });
    }
  });

  it("speichert das Gesendete nur verschlüsselt, ohne PIN, nicht im Änderungsprotokoll, und nur bis zur Klärung", async () => {
    const { id } = await abbrechen();
    const { ciphertext } = await auftragZeile(id);
    expect(Buffer.from(ciphertext).includes("Fristverlängerung")).toBe(false);
    const { decrypt } = await import("../../crypto.ts");
    const klartext = decrypt(ciphertext).toString("utf8");
    expect(klartext).toContain(nachricht.text);
    expect(klartext).not.toContain("geheime-pin");
    const audit = JSON.stringify(await sql`select old_value, new_value from audit_log where table_name = 'elster_jobs'`);
    expect(audit).not.toContain(nachricht.text);
    expect(audit).not.toContain("ciphertext");
    await elster.unklareUebermittlung(sperre());
    await klaeren(id, "nicht-angekommen");
    expect((await auftragZeile(id)).ciphertext).toBeNull();
  });

  it("nach einer Antwort von ERiC bleibt nichts Gesendetes am Auftrag, auch nach einer Ablehnung", async () => {
    const { client } = zaehlend();
    const abgelehnt: ElsterClient = { ...client, send: async () => ({ ok: false, code: 5, message: "abgelehnt", responseXml: "", serverResponseXml: "" }) };
    for (const c of [client, abgelehnt]) {
      const { auftrag } = await elster.starteAuftrag({ schluessel: "nachricht.a", vorgang: "send", actor, arbeit: () => senden(c) });
      while ((await elster.auftragStand(auftrag)).status === "laeuft") await new Promise((resolve) => setTimeout(resolve, 10));
      expect(await auftragZeile(auftrag)).toMatchObject({ status: "completed", ciphertext: null, lock_key: sperre() });
    }
    expect(await elster.unklareUebermittlung(sperre())).toBeNull();
  });

  it("zwei gleichzeitige Antworten: die erste gilt, die zweite wird abgelehnt", async () => {
    const { id } = await abbrechen();
    await elster.unklareUebermittlung(sperre());
    const antworten = await Promise.allSettled([klaeren(id, "angekommen"), klaeren(id, "angekommen")]);
    expect(antworten.map((a) => a.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await sql`select id from elster_messages`).toHaveLength(1);
    await expect(klaeren(id, "nicht-angekommen")).rejects.toThrow("schon geklärt");
  });

  it("ein laufender oder unbekannter Auftrag lässt sich nicht klären, und wer nur liest, klärt nichts", async () => {
    const { id } = await abbrechen();
    await expect(klaeren(id, "nicht-angekommen")).rejects.toThrow("schon geklärt");
    await expect(klaeren("00000000-0000-4000-8000-000000000000", "angekommen")).rejects.toThrow("nicht bekannt");
    await elster.unklareUebermittlung(sperre());
    await expect(actorDb.runReadOnly(() => klaeren(id, "nicht-angekommen"))).rejects.toThrow("nur Lesezugriff");
    expect(await actorDb.runReadOnly(() => elster.unklareUebermittlung(sperre()))).toMatchObject({ id });
  });

  it("verlangt einen Nachweis mit mindestens zehn Zeichen", () => {
    const angaben = { id: "00000000-0000-4000-8000-000000000000", ergebnis: "angekommen", nachweis: "  ja      " };
    expect(elster.klaerungSchema.safeParse(angaben).error?.issues[0]?.message).toBe("Trag als Nachweis mindestens 10 Zeichen ein.");
  });
});
