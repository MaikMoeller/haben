import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { makeTestCertificate } from "./graph/zertifikat-testhilfe.ts";

const certificate = makeTestCertificate();
const otherCertificate = makeTestCertificate();
const GUID = "11111111-2222-3333-4444-555555555555";
const SECRET = "geheimes-client-secret-0815";

describe.skipIf(!testDatabaseUrl)("Einstellungen für SMTP und Microsoft Graph (Postgres)", () => {
  let mail: typeof import("./mail.ts");
  let crypto: typeof import("../../crypto.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  const smtp = {
    host: "smtp.example.com",
    port: 465,
    secure: true,
    username: "max",
    password: "smtp-passwort-4711",
    fromAddress: "rechnung@testfirma.example",
    reminderTo: "max@testfirma.example",
    remindersEnabled: false,
    reminderDays: [],
  };
  const graph = {
    transport: "graph" as const,
    graphTenantId: GUID,
    graphClientId: GUID,
    graphAuth: "secret" as const,
    graphMailbox: "",
    clientSecret: SECRET,
    fromAddress: "rechnung@testfirma.example",
    reminderTo: "max@testfirma.example",
    remindersEnabled: false,
    reminderDays: [],
  };

  beforeAll(async () => {
    sql = await setupTestDb();
    mail = await import("./mail.ts");
    crypto = await import("../../crypto.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  const row = async () => (await sql`select * from mail_settings where id = 1`)[0]!;
  /** Alles, was das Audit-Log über mail_settings weiß, als Text */
  const auditText = async () =>
    (await sql`select coalesce(old_value::text, '') || coalesce(new_value::text, '') as t from audit_log where table_name = 'mail_settings'`)
      .map((r) => r.t)
      .join("\n");
  const reason = (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (e: Error) => e.message,
    );

  it("behandelt Eingaben ohne Versandweg wie SMTP und liefert nie das Passwort zurück", async () => {
    await mail.saveMailSettings(actor, smtp);
    expect((await row()).transport).toBe("smtp");
    const summary = (await mail.mailSettingsSummary())!;
    expect(summary.hasSecret).toBe(true);
    expect(summary).not.toHaveProperty("ciphertext");
    expect(await auditText()).not.toContain("smtp-passwort-4711");
  });

  it("speichert das Client Secret nur verschlüsselt, auch nicht im Audit-Log", async () => {
    await mail.saveMailSettings(actor, graph);
    const stored = await row();
    expect(stored.transport).toBe("graph");
    expect(stored.host).toBeNull();
    expect(stored.graph_tenant_id).toBe(GUID);
    expect(Buffer.from(stored.ciphertext).toString("utf8")).not.toContain(SECRET);
    expect(crypto.decrypt(stored.ciphertext).toString("utf8")).toBe(SECRET);
    const audit = await auditText();
    expect(audit).not.toContain(SECRET);
    expect(audit).not.toContain(Buffer.from(stored.ciphertext).toString("hex"));
    expect(audit).toContain(GUID);
    expect(await mail.mailSettingsSummary()).not.toHaveProperty("ciphertext");
  });

  it("behält das gespeicherte Secret, wenn das Feld leer bleibt", async () => {
    await mail.saveMailSettings(actor, { ...graph, clientSecret: "", fromName: "Muster" });
    expect(crypto.decrypt((await row()).ciphertext).toString("utf8")).toBe(SECRET);
  });

  it("verlangt beim Wechsel des Versandwegs ein neues Geheimnis", async () => {
    await mail.saveMailSettings(actor, smtp);
    expect(await reason(mail.saveMailSettings(actor, { ...graph, clientSecret: "" }))).toBe("Das Client Secret fehlt.");
    await mail.saveMailSettings(actor, graph);
    expect(await reason(mail.saveMailSettings(actor, { ...smtp, password: "" }))).toBe("Das Passwort fehlt.");
    expect(crypto.decrypt((await row()).ciphertext).toString("utf8")).toBe(SECRET);
  });

  it("prüft Tenant und Client", async () => {
    expect(await reason(mail.saveMailSettings(actor, { ...graph, graphClientId: "keine-guid" }))).toContain("Client-ID");
    expect(await reason(mail.saveMailSettings(actor, { ...graph, graphTenantId: "" }))).toContain("Tenant-ID");
  });

  it.skipIf(!certificate)("speichert nur den privaten Schlüssel des Zertifikats verschlüsselt und den Fingerabdruck im Klartext", async () => {
    const { certificatePem, privateKeyPem } = certificate!;
    await mail.saveMailSettings(actor, { ...graph, graphAuth: "certificate" as const, clientSecret: "", certificatePem, privateKeyPem });
    const stored = await row();
    expect(stored.graph_auth).toBe("certificate");
    expect(stored.graph_thumbprint).toMatch(/^[0-9a-f]{64}$/);
    expect(crypto.decrypt(stored.ciphertext).toString("utf8")).toContain("BEGIN PRIVATE KEY");
    const audit = await auditText();
    expect(audit).not.toContain("PRIVATE KEY");
    expect(audit).toContain(stored.graph_thumbprint);
    // Leere Felder behalten Zertifikat und Schlüssel
    await mail.saveMailSettings(actor, { ...graph, graphAuth: "certificate" as const, clientSecret: "", fromName: "Neu" });
    expect((await row()).graph_thumbprint).toBe(stored.graph_thumbprint);
  });

  it.skipIf(!certificate)("lehnt Zertifikat ohne Schlüssel und Schlüssel eines anderen Zertifikats ab", async () => {
    const other = otherCertificate!;
    const base = { ...graph, graphAuth: "certificate" as const, clientSecret: "" };
    expect(await reason(mail.saveMailSettings(actor, { ...base, certificatePem: certificate!.certificatePem }))).toContain("gehören zusammen");
    expect(await reason(mail.saveMailSettings(actor, { ...base, certificatePem: certificate!.certificatePem, privateKeyPem: other.privateKeyPem }))).toContain(
      "gehört nicht zu diesem Zertifikat",
    );
    expect(await reason(mail.saveMailSettings(actor, { ...base, certificatePem: "kein Zertifikat", privateKeyPem: other.privateKeyPem }))).toContain(
      "nicht lesbar",
    );
  });

  it("speichert die Antwortadresse ohne Leerzeichen am Rand; leer ist erlaubt, eine ungültige oder eine Liste nicht", async () => {
    await mail.saveMailSettings(actor, { ...smtp, replyTo: " antworten@testfirma.example " });
    expect((await row()).reply_to).toBe("antworten@testfirma.example");
    expect((await mail.mailSettingsSummary())!.replyTo).toBe("antworten@testfirma.example");
    expect(await reason(mail.saveMailSettings(actor, { ...smtp, replyTo: "keine-adresse" }))).toContain("Keine gültige E-Mail-Adresse");
    expect(await reason(mail.saveMailSettings(actor, { ...smtp, replyTo: "a@testfirma.example, b@testfirma.example" }))).toContain(
      "Keine gültige E-Mail-Adresse",
    );
    expect((await row()).reply_to).toBe("antworten@testfirma.example");
    await mail.saveMailSettings(actor, { ...smtp, replyTo: "" });
    expect((await row()).reply_to).toBe("");
    // Ohne das Feld, etwa aus einem älteren Aufrufer: leer
    await mail.saveMailSettings(actor, { ...smtp, replyTo: "antworten@testfirma.example" });
    await mail.saveMailSettings(actor, smtp);
    expect((await row()).reply_to).toBe("");
  });

  it("speichert Ordner und IMAP-Server für die Ablage gesendeter Mails, nur bei SMTP (#2326)", async () => {
    await mail.saveMailSettings(actor, { ...smtp, sentFolder: " Rechnungen gesendet ", imapHost: " imap.example.com " });
    expect(await row()).toMatchObject({ sent_folder: "Rechnungen gesendet", imap_host: "imap.example.com" });
    expect(await mail.mailSettingsSummary()).toMatchObject({ sentFolder: "Rechnungen gesendet", imapHost: "imap.example.com" });
    for (const ordner of ['Rechnung "neu"', "Ordner\\Unterordner", "Zeile\nzwei"]) {
      expect(await reason(mail.saveMailSettings(actor, { ...smtp, sentFolder: ordner }))).toContain("Der Ordnername darf keine");
    }
    expect(await reason(mail.saveMailSettings(actor, { ...smtp, imapHost: "imaps://imap.example.com" }))).toContain("Nur der Servername");
    expect((await row()).sent_folder).toBe("Rechnungen gesendet");
    // Microsoft 365 legt selbst ab: Beim Wechsel fallen Ordner und IMAP-Server weg
    await mail.saveMailSettings(actor, graph);
    expect(await row()).toMatchObject({ sent_folder: "", imap_host: "" });
    // Ohne die Felder, etwa aus einem älteren Aufrufer: keine Ablage
    await mail.saveMailSettings(actor, smtp);
    expect(await row()).toMatchObject({ sent_folder: "", imap_host: "" });
  });

  it("erzwingt die Spalten des Versandwegs in der Datenbank", async () => {
    await mail.saveMailSettings(actor, graph);
    await expect(sql`update mail_settings set graph_tenant_id = null where id = 1`).rejects.toThrow(/mail_settings_transport/);
    await expect(sql`update mail_settings set ciphertext = null where id = 1`).rejects.toThrow(/mail_settings_transport/);
  });

  it("schreibt den Versandweg in jede Zeile des Protokolls", async () => {
    const sent: unknown[] = [];
    mail.setMailTransportForTests(() => ({ sendMail: async (m) => void sent.push(m) }));
    await mail.saveMailSettings(actor, graph);
    await mail.sendTestMail(actor);
    await mail.saveMailSettings(actor, smtp);
    await mail.sendTestMail(actor);
    const log = await sql`select transport, ok from mail_log order by created_at`;
    expect(log.map((l) => [l.transport, l.ok])).toEqual([
      ["graph", true],
      ["smtp", true],
    ]);
    expect(sent).toHaveLength(2);
  });

  describe("Vorlagen in eigener Karte (#2501)", () => {
    const wartung = { id: "w1", name: "Wartung", kind: "rechnung" as const, language: "de" as const, subject: "Wartung {nummer}", body: "Hinweis zur Wartung" };

    it("speichert Vorlagen und benannte Vorlagen für sich; das Speichern des Zugangs lässt sie stehen", async () => {
      await mail.saveMailSettings(actor, smtp);
      await mail.saveMailTemplates(actor, { templates: { "rechnung:de": { subject: "Rechnung {nummer}", body: "" } }, namedTemplates: [wartung] });
      await mail.saveMailSettings(actor, { ...smtp, password: undefined, fromName: "Testfirma" });
      expect(await row()).toMatchObject({
        from_name: "Testfirma",
        templates: { "rechnung:de": { subject: "Rechnung {nummer}", body: "" } },
        named_templates: [wartung],
      });
    });

    it("prüft Name, Art, Sprache und doppelte Namen", async () => {
      const bad = (named: unknown[]) => reason(mail.saveMailTemplates(actor, { templates: {}, namedTemplates: named as never }));
      expect(await bad([{ ...wartung, name: " " }])).toMatch(/Name/);
      expect(await bad([{ ...wartung, kind: "mahnung", language: "en" }])).toMatch(/Mahnungen nur auf Deutsch/);
      expect(await bad([wartung, { ...wartung, id: "w2", name: "wartung" }])).toMatch(/schon/);
      // Beim Versand einer Abschlagsrechnung stehen auch die Vorlagen zu „Rechnung“ zur Wahl: dort derselbe Name nicht
      expect(await bad([wartung, { ...wartung, id: "w4", kind: "abschlag" }])).toMatch(/schon/);
      // „Standard“ heißt die Vorgabe
      expect(await bad([{ ...wartung, name: "standard" }])).toMatch(/Standard/);
      // derselbe Name in einer anderen Sprache ist erlaubt
      expect(await bad([wartung, { ...wartung, id: "w3", language: "en" }])).toBeNull();
    });

    it("höchstens 50 benannte Vorlagen, jede Kennung einmal", async () => {
      await mail.saveMailSettings(actor, smtp);
      const bad = (named: unknown[]) => reason(mail.saveMailTemplates(actor, { templates: {}, namedTemplates: named as never }));
      const viele = (n: number) => Array.from({ length: n }, (_, i) => ({ ...wartung, id: `w${i + 1}`, name: `Wartung ${i + 1}` }));
      expect(await bad(viele(50))).toBeNull();
      expect(await bad(viele(51))).toMatch(/Höchstens 50/);
      // gleiche Kennung, anderer Name: die Auswahl im Formular könnte die beiden nicht unterscheiden
      expect(await bad([wartung, { ...wartung, name: "Webdesign" }])).toMatch(/Doppelte Kennung/);
    });

    it("schützt die Vorlagen nach Entfernen des einzigen Instanzzugangs vor einer verspäteten Speicherung (#2758)", async () => {
      await sql`delete from mail_settings`;
      await sql`insert into mail_settings (transport, from_address, reminder_to, named_templates)
        values ('instance', '', 'max@testfirma.example', ${JSON.stringify([wartung])}::jsonb)`;
      expect(await mail.mailSettingsSummary()).toBeNull();
      await expect(mail.saveMailTemplates(actor, { templates: {}, namedTemplates: [] })).rejects.toThrow("E-Mail-Zugang");
      expect((await row()).named_templates).toEqual([wartung]);
    });

    it("ohne eingerichteten Zugang gibt es nichts zu speichern", async () => {
      await sql`delete from mail_settings`;
      expect(await reason(mail.saveMailTemplates(actor, { templates: {}, namedTemplates: [] }))).toMatch(/E-Mail-Zugang/);
    });
  });
});
