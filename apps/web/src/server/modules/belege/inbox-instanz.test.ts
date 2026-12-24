import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import nodemailer from "nodemailer";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Belegpostfach der Instanz (Postgres)", () => {
  let inbox: typeof import("./inbox.ts");
  let sql: postgres.Sql;
  let dir: string;
  const actor = "max";
  const log = vi.spyOn(console, "error");
  const config = { host: "imap.instanz.example", username: "postfach-2758", password: "passwort-2758", folder: "Eingang-2758" };
  beforeAll(async () => {
    sql = await setupTestDb();
    dir = mkdtempSync(join(tmpdir(), "haben-imap-"));
    const path = join(dir, "imap");
    writeFileSync(path, config.password + "\r\n");
    for (const [key, value] of Object.entries({
      HABEN_MAIL_IMAP_HOST: config.host,
      HABEN_MAIL_IMAP_PORT: "143",
      HABEN_MAIL_IMAP_USER: config.username,
      HABEN_MAIL_IMAP_PASSWORD: "",
      HABEN_MAIL_IMAP_PASSWORD_FILE: path,
      HABEN_MAIL_IMAP_FOLDER: config.folder,
    }))
      vi.stubEnv(key, value);
    inbox = await import("./inbox.ts");
  }, 30_000);
  beforeEach(async () => {
    log.mockReset().mockImplementation(() => {});
    await leeren(sql)`truncate inbox_settings,inbox_messages,documents cascade`;
  });
  afterAll(async () => {
    log.mockRestore();
    inbox?.setInboxConnectorForTests(null);
    vi.unstubAllEnvs();
    if (dir) rmSync(dir, { recursive: true, force: true });
    await sql?.end();
  });
  it("holt ohne Eintrag in der Oberfläche einen Beleg aus dem vorgegebenen Ordner", async () => {
    const seen: number[] = [];
    const message = await nodemailer.createTransport({ streamTransport: true, buffer: true }).sendMail({
      from: "shop@example.com",
      to: "kunde@example.org",
      subject: "Ihre Rechnung",
      attachments: [{ filename: "Rechnung.pdf", content: Buffer.from("%PDF-1.4\n% MF-0815\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n") }],
    });
    inbox.setInboxConnectorForTests(async (settings, password, folder) => {
      expect({ ...settings, password, folder }).toMatchObject({ ...config, port: 143, secure: false });
      return {
        unseen: async () => [1],
        envelopes: async function* () {
          yield { uid: 1, sender: "shop@example.com", receiptAttachment: true };
        },
        source: async () => ({ bytes: message.message as Buffer, tooLarge: false }),
        markSeen: async (uid) => void seen.push(uid),
        move: async () => {},
        remove: async () => {},
        close: async () => {},
      };
    });
    expect(await inbox.runDueInboxFetch()).toMatchObject({ messages: 1, documents: 1 });
    expect(seen).toEqual([1]);
    const summary = await inbox.inboxSummary();
    expect(summary.settings).toMatchObject({ managed: true, fixedFolder: true, host: null, lastRejected: 0, lastRunAt: expect.any(Date) });
    const all = JSON.stringify([summary, await sql`select * from inbox_settings`, await sql`select * from audit_log`]);
    for (const value of Object.values(config)) expect(all).not.toContain(value);
  });
  it("schützt den Zugang und den festen Ordner, lässt die Abrufregeln ändern", async () => {
    const saved = { transport: "instance" as const, username: "", afterFetch: "move" as const, archiveFolder: "Erledigt", enabled: false };
    await expect(inbox.saveInboxSettings(actor, { ...saved, archiveFolder: config.folder })).rejects.toThrow("Zielordner");
    await expect(inbox.saveInboxSettings(actor, { ...saved, host: "fremd.example" })).rejects.toThrow("Konfiguration");
    await expect(inbox.saveInboxSettings(actor, { ...config, host: "fremd.example", port: 993, secure: true })).rejects.toThrow("Konfiguration");
    await expect(inbox.deleteInboxSettings(actor)).rejects.toThrow("Konfiguration");
    await inbox.saveInboxSettings(actor, saved);
    expect(await inbox.runDueInboxFetch()).toBeNull();
    expect(await sql`select folder,archive_folder,after_fetch,enabled,ciphertext from inbox_settings`).toEqual([
      { folder: "INBOX", archive_folder: "Erledigt", after_fetch: "move", enabled: false, ciphertext: null },
    ]);
  });
  it.each([{ outboundFolder: "inbox" }, { afterFetch: "move" as const, archiveFolder: "INBOX" }])(
    "verhindert einen Abruf mit zusammenfallenden Ordnern nach dem Entfernen der Vorgabe (%j)",
    async (regeln) => {
      const { encrypt } = await import("../../crypto.ts");
      await sql`insert into inbox_settings(host,port,secure,username,ciphertext,folder)
        values('alt.example',993,true,'alt',${encrypt(Buffer.from("alt"))},'INBOX')`;
      await inbox.saveInboxSettings(actor, { transport: "instance", username: "", ...regeln });
      const modul = await import("../../env.ts");
      const normal = { ...modul.env(), HABEN_MAIL_IMAP_HOST: undefined, HABEN_MAIL_IMAP_FOLDER: undefined };
      const vorgabe = vi.spyOn(modul, "env").mockReturnValue(normal);
      const verbinden = vi.fn(async () => {
        throw new Error("Postfach geöffnet");
      });
      inbox.setInboxConnectorForTests(verbinden);
      try {
        await expect(inbox.runDueInboxFetch()).rejects.toThrow("Ordner");
        expect(verbinden).not.toHaveBeenCalled();
      } finally {
        vorgabe.mockRestore();
        inbox.setInboxConnectorForTests(null);
      }
    },
  );
  it("überstimmt den alten Zugang und gibt Serverantworten nicht an Browser oder Protokoll weiter", async () => {
    await sql`insert into inbox_settings(host,port,secure,username,ciphertext)values('alt.example',993,true,'alt',${Buffer.from("alt")})`;
    const opened: string[] = [];
    inbox.setInboxConnectorForTests(async (settings, password) => {
      opened.push(`${settings.transport} ${settings.host}`);
      throw Object.assign(new Error("Command failed"), { responseText: password, serverResponseCode: "AUTHENTICATIONFAILED" });
    });
    await expect(inbox.fetchInbox(actor)).rejects.toThrow("Konfiguration des Belegpostfachs und die Ordner prüfen. Details stehen im Server-Log.");
    expect(log.mock.calls).toEqual([["Belegpostfach der Instanz: AUTHENTICATIONFAILED"]]);
    expect(opened).toEqual([`instance ${config.host}`]);
    expect(await sql`select host,username from inbox_settings`).toEqual([{ host: "alt.example", username: "alt" }]);
    expect(JSON.stringify([await inbox.inboxSummary(), await sql`select * from audit_log`])).not.toContain(config.password);
  });
  it("nennt im Server-Log zusammenfallende Ordner und eine Mail, die sich nicht verschieben ließ", async () => {
    // Beide Regeln stammen aus der Zeit vor dem festen Ordner der Instanz
    await sql`insert into inbox_settings(transport,username,outbound_folder)values('instance','',${config.folder})`;
    await expect(inbox.fetchInbox(actor)).rejects.toThrow("Server-Log");
    expect(log.mock.calls).toEqual([["Belegpostfach der Instanz: Ausgangsordner und Eingangsordner müssen verschieden sein"]]);

    log.mockClear();
    await sql`update inbox_settings set outbound_folder = null, after_fetch = 'move', archive_folder = 'Fehlt'`;
    inbox.setInboxConnectorForTests(async () => ({
      unseen: async () => [1],
      envelopes: async function* () {
        yield { uid: 1, sender: "shop@example.com", receiptAttachment: true };
      },
      source: async () => ({ bytes: Buffer.from("From: shop@example.com\r\nMessage-ID: <verschieben@example.com>\r\n\r\nohne Anhang"), tooLarge: false }),
      markSeen: async () => {},
      move: async () => {
        throw Object.assign(new Error("Command failed"), { responseText: config.password, serverResponseCode: "TRYCREATE" });
      },
      remove: async () => {},
      close: async () => {},
    }));
    expect(await inbox.fetchInbox(actor)).toMatchObject({ messages: 1 });
    expect(log.mock.calls).toEqual([["Belegpostfach der Instanz: TRYCREATE"]]);
    expect((await inbox.inboxSummary()).settings?.lastError).toContain("Details stehen im Server-Log.");
  });
  it("lässt eine Mail auf Wunsch unverändert und holt sie nicht noch einmal", async () => {
    await inbox.saveInboxSettings(actor, { transport: "instance", username: "", afterFetch: "keep" });
    const changes: string[] = [];
    inbox.setInboxConnectorForTests(async () => ({
      unseen: async () => [1],
      envelopes: async function* () {
        yield { uid: 1, sender: "shop@example.com", receiptAttachment: true, messageId: "<bleibt@example.com>" };
      },
      source: async () => ({ bytes: Buffer.from("From: shop@example.com\r\nMessage-ID: <bleibt@example.com>\r\n\r\nohne Anhang"), tooLarge: false }),
      markSeen: async () => void changes.push("gelesen"),
      move: async () => void changes.push("verschoben"),
      remove: async () => void changes.push("gelöscht"),
      close: async () => {},
    }));
    expect(await inbox.fetchInbox(actor)).toMatchObject({ messages: 1 });
    expect(await inbox.fetchInbox(actor)).toMatchObject({ messages: 0 });
    expect(changes).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });
});
