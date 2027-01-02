import { simpleParser } from "mailparser";
import nodemailer from "nodemailer";
import type { MessageStructureObject } from "imapflow";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mayCarryReceipt } from "./inbox-imap.ts";

type Mail = Parameters<ReturnType<typeof nodemailer.createTransport>["sendMail"]>[0];

describe.skipIf(!testDatabaseUrl)("Belege per E-Mail (Postgres)", () => {
  let inbox: typeof import("./inbox.ts");
  let ausgang: typeof import("./inbox-ausgang.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  /** Postfach im Speicher: UID → Quelltext, gelesen ja/nein */
  type Box = Map<number, { source: Buffer; seen: boolean; tooLarge?: boolean }>;
  let box: Box;
  /** Der Ordner „Ausgang“ des Postfachs; alle anderen Ordner liegen in `box` */
  let outBox: Box;
  let failFolder: string | null = null;
  let failConnect = false;
  let lastPassword = "";
  /** Ordner, für die ein Abruf eine Verbindung geöffnet hat */
  let folders: string[] = [];
  /** Mails, die der Abruf in einen Ordner verschoben hat: Betreff → Zielordner */
  let moved: Record<string, string> = {};

  const pdf = (text: string) => Buffer.from(`%PDF-1.4\n% ${text}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`);
  const composer = nodemailer.createTransport({ streamTransport: true, buffer: true });
  const build = async (mail: Mail) =>
    (await composer.sendMail({ from: "Funknetz <rechnung@funknetz.example>", to: "belege@mustermann.example", ...mail })).message as Buffer;
  const deliver = async (...mails: Mail[]) => {
    for (const mail of mails) box.set(box.size + 1, { source: await build(mail), seen: false });
  };
  const deliverOut = async (...mails: Mail[]) => {
    for (const mail of mails) outBox.set(outBox.size + 1, { source: await build(mail), seen: false });
  };

  const memoryOf = (): Box => box;
  const memory: Parameters<typeof import("./inbox.ts").setInboxConnectorForTests>[0] = async (_settings, password, folder) => {
    lastPassword = password;
    folders.push(folder);
    if (failConnect) throw new Error("AUTHENTICATIONFAILED");
    if (failFolder === folder) throw new Error("Mailbox doesn't exist");
    const box = folder === "Ausgang" ? outBox : memoryOf();
    return {
      envelopes: async function* (uids) {
        for (const uid of uids) {
          const mail = await simpleParser(box.get(uid)!.source);
          // Die Struktur, die der Server meldete, nachgebaut aus den Teilen, die mailparser erkennt; eingebettete unter multipart/related
          const part = (a: (typeof mail.attachments)[number]): MessageStructureObject => ({
            type: a.contentType,
            disposition: a.contentDisposition,
            id: a.cid,
            dispositionParameters: a.filename ? { filename: a.filename } : undefined,
          });
          const structure: MessageStructureObject = {
            type: "multipart/mixed",
            childNodes: [
              { type: "text/plain" },
              ...mail.attachments.filter((a) => !a.related).map(part),
              { type: "multipart/related", childNodes: mail.attachments.filter((a) => a.related).map(part) },
            ],
          };
          yield { uid, sender: mail.from?.value[0]?.address ?? "", receiptAttachment: mayCarryReceipt(structure) };
        }
      },
      unseen: async () => [...box].filter(([, m]) => !m.seen).map(([uid]) => uid),
      source: async (uid) => {
        const { source, tooLarge = false } = box.get(uid)!;
        // Zu groß: der echte Abruf liefert dann nur die Kopfzeilen
        return { bytes: tooLarge ? source.subarray(0, source.indexOf("\r\n\r\n") + 4) : source, tooLarge };
      },
      markSeen: async (uid) => {
        box.get(uid)!.seen = true;
      },
      move: async (uid, target) => {
        moved[(await simpleParser(box.get(uid)!.source)).messageId!] = target;
        box.delete(uid);
      },
      remove: async (uid) => {
        box.delete(uid);
      },
      close: async () => {},
    };
  };

  beforeAll(async () => {
    sql = await setupTestDb();
    inbox = await import("./inbox.ts");
    ausgang = await import("./inbox-ausgang.ts");
    inbox.setInboxConnectorForTests(memory);
  }, 30_000);

  afterAll(async () => {
    inbox.setInboxConnectorForTests(null);
    await sql?.end();
  });

  beforeEach(async () => {
    box = new Map();
    outBox = new Map();
    failFolder = null;
    failConnect = false;
    folders = [];
    moved = {};
    await leeren(sql)`truncate inbox_messages, inbox_outgoing, inbox_settings, document_amounts, documents cascade`;
  });

  /** Lässt das Ablegen von „kaputt.pdf“ in der Datenbank scheitern, solange `run` läuft */
  const kaputtAblehnen = async <T>(run: () => Promise<T>): Promise<T> => {
    await sql`alter table documents add constraint test_kaputt check (filename <> 'kaputt.pdf')`;
    try {
      return await run();
    } finally {
      await sql`alter table documents drop constraint test_kaputt`;
    }
  };

  const settings = { host: "imap.example.com", port: 993, secure: true, username: "belege@mustermann.example", password: "geheim", folder: "Belege" };

  it("erklärt einen Server ohne STARTTLS auf Deutsch und lässt andere Fehler unverändert", () => {
    expect(inbox.connectErrorText(new Error("Server does not support STARTTLS"))).toMatch(/kein STARTTLS.*Port 993/);
    expect(inbox.connectErrorText(new Error("AUTHENTICATIONFAILED"))).toBe("AUTHENTICATIONFAILED");
    expect(inbox.connectErrorText(new Error("STARTTLS: self-signed certificate"))).toBe("STARTTLS: self-signed certificate");
  });

  it("legt Anhänge als Belege ab, überspringt Signaturbilder und Fremdes, markiert gelesen", async () => {
    await expect(inbox.fetchInbox(actor)).rejects.toThrow(/kein Postfach/);
    await expect(inbox.saveInboxSettings(actor, { ...settings, password: "" })).rejects.toThrow(/Passwort fehlt/);
    await inbox.saveInboxSettings(actor, settings);

    await deliver(
      {
        subject: "Ihre Rechnung MF-0815",
        messageId: "<mf-0815@funknetz.example>",
        html: '<p>Anbei</p><img src="cid:logo">',
        attachments: [
          { filename: "Rechnung-MF-0815.pdf", content: pdf("MF-0815") },
          { filename: "logo.png", content: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]), cid: "logo", contentDisposition: "inline" },
          { filename: "AGB.docx", content: Buffer.from("PK\u0003\u0004 kein Beleg") },
        ],
      },
      { subject: "Newsletter", messageId: "<news@funknetz.example>", text: "Ohne Anhang" },
      // Dieselbe Rechnung noch einmal weitergeleitet
      { subject: "Fwd: Ihre Rechnung MF-0815", messageId: "<fwd@mustermann.example>", attachments: [{ filename: "Rechnung.pdf", content: pdf("MF-0815") }] },
    );

    const result = await inbox.fetchInbox(actor);
    expect(result).toEqual({ messages: 2, documents: 1, duplicates: 1, skipped: 1, rejected: 0, withoutReceipt: 1 });
    expect(lastPassword).toBe("geheim");
    const [zugang] = await sql`select ciphertext from inbox_settings`;
    expect(Buffer.from(zugang!.ciphertext).toString("utf8")).not.toContain("geheim");
    // Der Newsletter ohne Anhang bleibt ungelesen
    expect([...box.values()].map((m) => m.seen)).toEqual([true, false, true]);

    const docs = await sql`select filename, note from documents`;
    expect(docs.map((d) => ({ ...d }))).toEqual([
      { filename: "Rechnung-MF-0815.pdf", note: "Per E-Mail von Funknetz <rechnung@funknetz.example>, Betreff „Ihre Rechnung MF-0815“" },
    ]);
    const log = await sql`select message_id, cardinality(document_ids) as docs, duplicates, skipped from inbox_messages order by created_at, message_id`;
    expect(log.map((r) => [r.message_id, r.docs, r.duplicates, r.skipped])).toEqual(
      expect.arrayContaining([
        ["<mf-0815@funknetz.example>", 1, 0, ["AGB.docx: Erlaubt sind PDF, JPEG, PNG, WebP, HEIC und E-Rechnungs-XML."]],
        ["<fwd@mustermann.example>", 0, 1, []],
      ]),
    );

    // Wieder ungelesen markiert: schon verarbeitet, kein zweiter Eintrag
    box.get(1)!.seen = false;
    expect(await inbox.fetchInbox(actor)).toEqual({ messages: 0, documents: 0, duplicates: 0, skipped: 0, rejected: 0, withoutReceipt: 1 });
    expect(box.get(1)!.seen).toBe(true);
    expect(await sql`select 1 from inbox_messages`).toHaveLength(2);
    const summary = await inbox.inboxSummary();
    expect(summary.settings).toMatchObject({ folder: "Belege", lastError: null });
    expect(summary.settings).not.toHaveProperty("ciphertext");
  });

  describe("Nach dem Abruf", () => {
    const rechnung = (id: string) => ({ subject: id, messageId: `<${id}@funknetz.example>`, attachments: [{ filename: `${id}.pdf`, content: pdf(id) }] });

    it("löscht abgelegte Mails, lässt aber Mails nicht freigegebener Absender liegen", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "delete", allowedSenders: ["funknetz.example"] });
      await deliver(rechnung("eins"), { ...rechnung("fremd"), from: "Spam <spam@fremd.example>" });
      expect(await inbox.fetchInbox(actor)).toEqual({ messages: 1, documents: 1, duplicates: 0, skipped: 0, rejected: 1 });
      expect([...box.keys()]).toEqual([2]);
      expect(box.get(2)!.seen).toBe(false);
      expect(await sql`select 1 from documents`).toHaveLength(1);
    });

    // Fünf Mails in einem Abruf, dazu zwei DDL-Befehle mit exklusiver Sperre auf documents: ohne Last rund 0,2 s, auf
    // einem überlasteten CI-Runner aber über den 5 s Standard (Lauf 45166566255: Nachbartests 1 bis 3 s statt 0,1 s)
    it("löscht keine Mail, an der die Verarbeitung scheitert, keine mit übersprungenem Anhang und keine ohne Anhang", { timeout: 30_000 }, async () => {
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "delete" });
      await deliver(
        rechnung("kaputt"),
        {
          ...rechnung("gemischt"),
          attachments: [
            { filename: "gemischt.pdf", content: pdf("gemischt") },
            { filename: "AGB.docx", content: Buffer.from("PK") },
          ],
        },
        rechnung("riesig"),
        rechnung("gut"),
        { subject: "Newsletter", messageId: "<news@funknetz.example>", text: "Ohne Anhang" },
      );
      box.get(3)!.tooLarge = true;
      await kaputtAblehnen(() => inbox.fetchInbox(actor));
      // Übrig: kaputt, gemischt und riesig, als gelesen markiert, der Newsletter ohne Anhang ungelesen; nur gut ist weg
      expect([...box.entries()].map(([uid, m]) => [uid, m.seen])).toEqual([
        [1, true],
        [2, true],
        [3, true],
        [5, false],
      ]);
      expect(Object.keys(moved)).toEqual([]);
    });

    it("löscht eine wieder ungelesene Mail nicht, deren früherer Abruf einen Anhang übersprungen hat", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "delete" });
      await deliver({
        ...rechnung("gemischt"),
        attachments: [
          { filename: "gemischt.pdf", content: pdf("gemischt") },
          { filename: "AGB.docx", content: Buffer.from("PK\u0003\u0004") },
        ],
      });
      await inbox.fetchInbox(actor);
      expect(box.get(1)!.seen).toBe(true);
      // Wieder ungelesen (oder der Lauf brach nach dem Ablegen vor dem Markieren ab): schon protokolliert, aber nicht verlustfrei
      box.get(1)!.seen = false;
      await inbox.fetchInbox(actor);
      expect(box.has(1)).toBe(true);
      expect(box.get(1)!.seen).toBe(true);
    });

    it("löscht eine wieder ungelesene zu große Mail nicht", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "delete" });
      await deliver(rechnung("riesig"));
      box.get(1)!.tooLarge = true;
      await inbox.fetchInbox(actor);
      box.get(1)!.seen = false;
      await inbox.fetchInbox(actor);
      expect(box.has(1)).toBe(true);
    });

    it("löscht eine wieder ungelesene, verlustfrei abgelegte Mail", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "seen" });
      await deliver(rechnung("gut"));
      await inbox.fetchInbox(actor);
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "delete" });
      box.get(1)!.seen = false;
      await inbox.fetchInbox(actor);
      expect(box.has(1)).toBe(false);
    });

    it("löscht eine wieder ungelesene Mail, deren Anhang als Dublette abgelegt war", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "seen" });
      await deliver(rechnung("gut"), { ...rechnung("gut"), subject: "Fwd", messageId: "<fwd@funknetz.example>" });
      await inbox.fetchInbox(actor);
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "delete" });
      box.get(2)!.seen = false;
      await inbox.fetchInbox(actor);
      expect(box.has(2)).toBe(false);
      expect(box.has(1)).toBe(true);
    });

    it("verschiebt abgelegte Mails in den Zielordner und lässt fehlgeschlagene im Eingang", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "move", archiveFolder: " Belege/Abgeholt " });
      await deliver(rechnung("kaputt"), rechnung("gut"));
      await kaputtAblehnen(() => inbox.fetchInbox(actor));
      expect(moved).toEqual({ "<gut@funknetz.example>": "Belege/Abgeholt" });
      expect([...box.entries()].map(([uid, m]) => [uid, m.seen])).toEqual([[1, true]]);
      expect((await inbox.inboxSummary()).settings).toMatchObject({ afterFetch: "move", archiveFolder: "Belege/Abgeholt" });
    });

    it("lässt in der Datenbank nur bekannte Werte für „Nach dem Abruf“ zu", async () => {
      await inbox.saveInboxSettings(actor, settings);
      await expect(sql`update inbox_settings set after_fetch = 'archivieren'`).rejects.toThrow(/inbox_settings_after_fetch/);
    });

    it("braucht für „verschieben“ einen eigenen Zielordner und vergisst ihn bei anderen Einstellungen", async () => {
      await expect(inbox.saveInboxSettings(actor, { ...settings, afterFetch: "move" })).rejects.toThrow(/Zielordner fehlt/);
      await expect(inbox.saveInboxSettings(actor, { ...settings, afterFetch: "move", archiveFolder: "belege" })).rejects.toThrow(/anderer sein/);
      await expect(inbox.saveInboxSettings(actor, { ...settings, afterFetch: "move", archiveFolder: "Ausgang", outboundFolder: "AUSGANG" })).rejects.toThrow(
        /anderer sein/,
      );
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "move", archiveFolder: "Archiv" });
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "seen", archiveFolder: "Archiv" });
      expect((await inbox.inboxSummary()).settings).toMatchObject({ afterFetch: "seen", archiveFolder: null });
    });

    it("markiert eine Mail gelesen, wenn das Verschieben scheitert, meldet den Fehler und hält den Abruf nicht an", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "move", archiveFolder: "Archiv" });
      await deliver(rechnung("eins"), rechnung("zwei"));
      inbox.setInboxConnectorForTests(async (...args) => ({
        ...(await memory(...args)),
        move: async () => {
          throw new Error("TRYCREATE Mailbox doesn't exist");
        },
      }));
      try {
        // Beide Mails werden abgelegt; die erste hält den Abruf nicht an
        await expect(inbox.fetchInbox(actor)).resolves.toMatchObject({ messages: 2, documents: 2 });
      } finally {
        inbox.setInboxConnectorForTests(memory);
      }
      expect([...box.values()].map((m) => m.seen)).toEqual([true, true]);
      expect((await inbox.inboxSummary()).settings?.lastError).toMatch(/TRYCREATE.*\(und 1 weitere\)/);
      expect(await sql`select 1 from documents`).toHaveLength(2);
      // Der nächste Lauf hat keinen Fehler und legt nichts doppelt ab
      await inbox.fetchInbox(actor);
      expect((await inbox.inboxSummary()).settings?.lastError).toBeNull();
      expect(await sql`select 1 from documents`).toHaveLength(2);
    });

    it("speichert auch den Fehler beim Verschieben in einer Zeile", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "move", archiveFolder: "Archiv" });
      await deliver(rechnung("eins"));
      inbox.setInboxConnectorForTests(async (...args) => ({
        ...(await memory(...args)),
        move: async () => {
          throw new Error("Mail 1 ließ sich nicht nach „Er\u0085le\u2028digt“ verschieben");
        },
      }));
      try {
        await inbox.fetchInbox(actor);
      } finally {
        inbox.setInboxConnectorForTests(memory);
      }
      expect((await inbox.inboxSummary()).settings?.lastError).toBe("Mail 1 ließ sich nicht nach „Er le digt“ verschieben");
    });

    it("markiert eine Mail gelesen, wenn das Löschen scheitert", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "delete" });
      await deliver(rechnung("eins"));
      inbox.setInboxConnectorForTests(async (...args) => ({
        ...(await memory(...args)),
        remove: async () => {
          throw new Error("Mail 1 ließ sich nicht löschen.");
        },
      }));
      try {
        await inbox.fetchInbox(actor);
      } finally {
        inbox.setInboxConnectorForTests(memory);
      }
      expect(box.get(1)!.seen).toBe(true);
      expect((await inbox.inboxSummary()).settings?.lastError).toMatch(/ließ sich nicht löschen/);
    });

    it("löscht eine wieder ungelesene Mail nicht, deren Beleg inzwischen gelöscht wurde", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "seen" });
      await deliver(rechnung("weg"));
      await inbox.fetchInbox(actor);
      const [doc] = await inbox.inboxSummary().then(() => sql`select id from documents`);
      const documents = await import("./documents.ts");
      await documents.deleteDocument(actor, doc!.id);
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "delete" });
      box.get(1)!.seen = false;
      await inbox.fetchInbox(actor);
      expect(box.has(1)).toBe(true);
      expect(box.get(1)!.seen).toBe(true);
    });

    it("löscht eine Mail nicht, deren Message-ID eine andere, abgelegte Mail trägt", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "seen" });
      await deliver(rechnung("erste"), { ...rechnung("zweite"), messageId: "<erste@funknetz.example>" });
      box.get(2)!.seen = true;
      await inbox.fetchInbox(actor);
      await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "delete" });
      box.get(2)!.seen = false;
      await inbox.fetchInbox(actor);
      // Der Anhang der zweiten Mail liegt nicht in Haben
      expect(box.has(2)).toBe(true);
    });
  });

  it("lädt zu große Mails nicht, vermerkt sie und markiert sie gelesen", async () => {
    await inbox.saveInboxSettings(actor, settings);
    await deliver({ subject: "Riesig", messageId: "<riesig@funknetz.example>", attachments: [{ filename: "Rechnung.pdf", content: pdf("gross") }] });
    box.get(1)!.tooLarge = true;
    expect(await inbox.fetchInbox(actor)).toEqual({ messages: 1, documents: 0, duplicates: 0, skipped: 1, rejected: 0 });
    expect(box.get(1)!.seen).toBe(true);
    const [log] = await sql`select subject, skipped from inbox_messages where message_id = '<riesig@funknetz.example>'`;
    expect(log).toEqual({ subject: "Riesig", skipped: ["Mail größer als 60 MB, Anhänge bitte einzeln hochladen"] });
    expect(await sql`select 1 from documents`).toHaveLength(0);
  });

  it("entfernt Steuerzeichen aus Absender, Betreff und Dateinamen", async () => {
    await inbox.saveInboxSettings(actor, settings);
    // Postgres-Text kann kein NUL speichern; vorher brach daran jeder Abruf ab
    await deliver({
      from: "Fun\u0000knetz <rechnung@funknetz.example>",
      subject: "Rechnung\u0000 MF-1\u0007",
      messageId: "<nul@funknetz.example>",
      attachments: [{ filename: "Rech\u0000nung.pdf", content: pdf("MF-1") }],
    });
    expect(await inbox.fetchInbox(actor)).toEqual({ messages: 1, documents: 1, duplicates: 0, skipped: 0, rejected: 0 });
    const [doc] = await sql`select filename, note from documents`;
    expect(doc).toEqual({ filename: "Rechnung.pdf", note: "Per E-Mail von Funknetz <rechnung@funknetz.example>, Betreff „Rechnung MF-1“" });
  });

  it("überspringt eine Mail, an der die Verarbeitung scheitert, statt den Eingang zu blockieren", async () => {
    await inbox.saveInboxSettings(actor, settings);
    await deliver(
      { subject: "Kaputt", messageId: "<kaputt@funknetz.example>", attachments: [{ filename: "kaputt.pdf", content: pdf("kaputt") }] },
      { subject: "Gut", messageId: "<gut@funknetz.example>", attachments: [{ filename: "gut.pdf", content: pdf("gut") }] },
    );
    expect(await kaputtAblehnen(() => inbox.fetchInbox(actor))).toEqual({ messages: 2, documents: 1, duplicates: 0, skipped: 1, rejected: 0 });
    expect([...box.values()].every((m) => m.seen)).toBe(true);
    expect((await sql`select filename from documents`).map((d) => d.filename)).toEqual(["gut.pdf"]);
    const [log] = await sql`select subject, skipped from inbox_messages where message_id = '<kaputt@funknetz.example>'`;
    expect(log!.subject).toBe("Kaputt");
    expect(log!.skipped).toEqual([expect.stringMatching(/^Verarbeitung fehlgeschlagen: .*test_kaputt/)]);
    expect((await inbox.inboxSummary()).settings?.lastError).toBeNull();
  });

  it("holt eine fehlgeschlagene Mail nach, wenn sie im Postfach wieder als ungelesen markiert ist", async () => {
    await inbox.saveInboxSettings(actor, settings);
    await deliver({ subject: "Kaputt", messageId: "<nochmal@funknetz.example>", attachments: [{ filename: "kaputt.pdf", content: pdf("nochmal") }] });
    expect(await kaputtAblehnen(() => inbox.fetchInbox(actor))).toEqual({ messages: 1, documents: 0, duplicates: 0, skipped: 1, rejected: 0 });
    // Ursache behoben (z. B. Speicher wieder da), Mail im Postfach wieder auf ungelesen gesetzt
    box.get(1)!.seen = false;
    expect(await inbox.fetchInbox(actor)).toEqual({ messages: 1, documents: 1, duplicates: 0, skipped: 0, rejected: 0 });
    expect((await sql`select filename from documents`).map((d) => d.filename)).toEqual(["kaputt.pdf"]);
    // inbox_messages ist nur zu ergänzen: der Fehlschlag bleibt protokolliert, das Nachholen kommt dazu
    const logs =
      await sql`select cardinality(document_ids) as documents, skipped from inbox_messages where message_id like '<nochmal@funknetz.example>%' order by created_at`;
    expect(logs).toEqual([
      { documents: 0, skipped: [expect.stringMatching(/^Verarbeitung fehlgeschlagen: /)] },
      { documents: 1, skipped: [] },
    ]);
    // Danach gilt sie als abgerufen
    box.get(1)!.seen = false;
    expect(await inbox.fetchInbox(actor)).toEqual({ messages: 0, documents: 0, duplicates: 0, skipped: 0, rejected: 0 });
  });

  it("protokolliert jeden weiteren Fehlschlag und holt die Mail auch nach vielen Versuchen noch ab", async () => {
    await inbox.saveInboxSettings(actor, settings);
    await deliver({ subject: "Kaputt", messageId: "<oft@funknetz.example>", attachments: [{ filename: "kaputt.pdf", content: pdf("oft") }] });
    await kaputtAblehnen(async () => {
      for (let attempt = 1; attempt <= 7; attempt++) {
        box.get(1)!.seen = false;
        expect(await inbox.fetchInbox(actor), `Versuch ${attempt}`).toEqual({ messages: 1, documents: 0, duplicates: 0, skipped: 1, rejected: 0 });
      }
    });
    box.get(1)!.seen = false;
    expect(await inbox.fetchInbox(actor)).toEqual({ messages: 1, documents: 1, duplicates: 0, skipped: 0, rejected: 0 });
    // Jeder Versuch unter eigenem Schlüssel, keiner von onConflictDoNothing verschluckt
    const logs = (await sql`select message_id, cardinality(document_ids) as documents from inbox_messages`).sort((a, b) =>
      a.message_id < b.message_id ? -1 : 1,
    );
    expect(logs).toEqual([
      { message_id: "<oft@funknetz.example>", documents: 0 },
      { message_id: "<oft@funknetz.example> (nachgeholt 2)", documents: 0 },
      { message_id: "<oft@funknetz.example> (nachgeholt 3)", documents: 0 },
      { message_id: "<oft@funknetz.example> (nachgeholt 4)", documents: 0 },
      { message_id: "<oft@funknetz.example> (nachgeholt 5)", documents: 0 },
      { message_id: "<oft@funknetz.example> (nachgeholt 6)", documents: 0 },
      { message_id: "<oft@funknetz.example> (nachgeholt 7)", documents: 1 },
      { message_id: "<oft@funknetz.example> (nachgeholt)", documents: 0 },
    ]);
    box.get(1)!.seen = false;
    expect(await inbox.fetchInbox(actor)).toEqual({ messages: 0, documents: 0, duplicates: 0, skipped: 0, rejected: 0 });
  });

  it("hält eine Mail, deren Message-ID wie ein Nachhol-Schlüssel beginnt, von einer anderen getrennt", async () => {
    await inbox.saveInboxSettings(actor, settings);
    // mailparser macht daraus „<kollision@funknetz.example> (nachgeholt)>“
    await deliver({ subject: "B", messageId: "<kollision@funknetz.example> (nachgeholt)", attachments: [{ filename: "b.pdf", content: pdf("b") }] });
    await deliver({ subject: "A", messageId: "<kollision@funknetz.example>", attachments: [{ filename: "a.pdf", content: pdf("a") }] });
    expect(await inbox.fetchInbox(actor)).toEqual({ messages: 2, documents: 2, duplicates: 0, skipped: 0, rejected: 0 });
    expect((await sql`select filename from documents order by filename`).map((d) => d.filename)).toEqual(["a.pdf", "b.pdf"]);
  });

  it("holt auch eine Mail mit sehr langer Message-ID genau einmal ab, nach einem Fehlschlag wieder, und die Mails danach", async () => {
    await inbox.saveInboxSettings(actor, settings);
    // Je Zeichen drei Bytes und wechselnd, damit PostgreSQL den Wert nicht klein komprimiert
    const long = Array.from({ length: 985 }, (_, i) => String.fromCodePoint(0x4e00 + ((i * 7919) % 20000))).join("");
    const source = (
      await build({ subject: "Lang", messageId: "<platzhalter@funknetz.example>", attachments: [{ filename: "kaputt.pdf", content: pdf("lang") }] })
    )
      .toString("latin1")
      .replace("<platzhalter@", `<${Buffer.from(long).toString("latin1")}@`);
    box.set(1, { source: Buffer.from(source, "latin1"), seen: false });
    await deliver({ subject: "Danach", messageId: "<danach@funknetz.example>", attachments: [{ filename: "danach.pdf", content: pdf("danach") }] });
    await kaputtAblehnen(async () => {
      expect(await inbox.fetchInbox(actor)).toEqual({ messages: 2, documents: 1, duplicates: 0, skipped: 1, rejected: 0 });
    });
    box.get(1)!.seen = false;
    expect(await inbox.fetchInbox(actor)).toEqual({ messages: 1, documents: 1, duplicates: 0, skipped: 0, rejected: 0 });
    box.get(1)!.seen = false;
    expect(await inbox.fetchInbox(actor)).toEqual({ messages: 0, documents: 0, duplicates: 0, skipped: 0, rejected: 0 });
    expect((await sql`select message_id from inbox_messages where subject = 'Lang' order by message_id`).map((row) => row.message_id)).toEqual([
      expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      expect.stringMatching(/^sha256:[0-9a-f]{64} \(nachgeholt\)$/),
    ]);
  });

  it("merkt sich Fehler beim Verbinden und hält das Passwort aus dem Protokoll", async () => {
    const max = Number((await sql`select coalesce(max(id), 0) as max from audit_log`)[0]!.max);
    await inbox.saveInboxSettings(actor, settings);
    failConnect = true;
    await expect(inbox.fetchInbox(actor)).rejects.toThrow(/AUTHENTICATIONFAILED/);
    expect((await inbox.inboxSummary()).settings?.lastError).toBe("AUTHENTICATIONFAILED");
    // Der Abruf schreibt nichts ins Protokoll, nur das Anlegen
    const audit = await sql`select action, new_value from audit_log where table_name = 'inbox_settings' and id > ${max} order by id`;
    expect(audit.map((r) => r.action)).toEqual(["INSERT"]);
    expect(audit[0]!.new_value).not.toHaveProperty("ciphertext");
    await sql`update inbox_settings set enabled = false`;
    expect(await inbox.runDueInboxFetch()).toBeNull();
  });

  it("holt nur Mails freigegebener Absender, lässt die übrigen ungelesen und zählt sie nur", async () => {
    await inbox.saveInboxSettings(actor, { ...settings, allowedSenders: ["Rechnung@Funknetz.example", "@Lieferant.example"] });
    await deliver(
      { subject: "Funknetz", messageId: "<a@funknetz.example>", attachments: [{ filename: "a.pdf", content: pdf("a") }] },
      {
        from: "Buchhaltung <buchhaltung@lieferant.example>",
        subject: "Lieferant",
        messageId: "<b@lieferant.example>",
        attachments: [{ filename: "b.pdf", content: pdf("b") }],
      },
      { from: "Spam <chef@fremd.example>", subject: "Gewinn", messageId: "<c@fremd.example>", attachments: [{ filename: "c.pdf", content: pdf("c") }] },
      // Nur die Domain eines Eintrags mit Adresse reicht nicht, Unterdomains auch nicht
      {
        from: "Funknetz <andere@funknetz.example>",
        subject: "Andere Adresse",
        messageId: "<d@funknetz.example>",
        attachments: [{ filename: "d.pdf", content: pdf("d") }],
      },
      { from: "x@sub.lieferant.example", subject: "Unterdomain", messageId: "<e@lieferant.example>", attachments: [{ filename: "e.pdf", content: pdf("e") }] },
    );
    expect(await inbox.fetchInbox(actor)).toEqual({ messages: 2, documents: 2, duplicates: 0, skipped: 0, rejected: 3 });
    expect([...box.values()].map((m) => m.seen)).toEqual([true, true, false, false, false]);
    expect((await sql`select filename from documents order by filename`).map((d) => d.filename)).toEqual(["a.pdf", "b.pdf"]);
    // Von abgelehnten Mails bleibt nichts im Protokoll, weder Absender noch Betreff; nur die Zahl steht bei den Einstellungen
    expect((await sql`select message_id from inbox_messages order by message_id`).map((r) => r.message_id)).toEqual([
      "<a@funknetz.example>",
      "<b@lieferant.example>",
    ]);
    expect((await inbox.inboxSummary()).settings).toMatchObject({ lastRejected: 3 });
    expect(await inbox.fetchInbox(actor)).toEqual({ messages: 0, documents: 0, duplicates: 0, skipped: 0, rejected: 3 });
    expect(await sql`select 1 from inbox_messages`).toHaveLength(2);

    // Absender nachträglich freigegeben: die ungelesene Mail wird nachgeholt
    await inbox.saveInboxSettings(actor, { ...settings, allowedSenders: ["fremd.example"] });
    expect(await inbox.fetchInbox(actor)).toEqual({ messages: 1, documents: 1, duplicates: 0, skipped: 0, rejected: 2 });
    expect(box.get(3)!.seen).toBe(true);
    expect(await sql`select 1 from inbox_messages where message_id = '<c@fremd.example>'`).toHaveLength(1);
    expect((await inbox.inboxSummary()).settings).toMatchObject({ lastRejected: 2 });
  });

  it("holt je Lauf höchstens 50 Mails mit möglichem Beleg; die übrigen bleiben ungelesen für den nächsten Lauf", { timeout: 30_000 }, async () => {
    await inbox.saveInboxSettings(actor, settings);
    await deliver(
      ...Array.from({ length: 51 }, (_, i) => ({
        subject: `RE-${i}`,
        messageId: `<re${i}@funknetz.example>`,
        attachments: [{ filename: `re${i}.pdf`, content: pdf(`re${i}`) }],
      })),
    );
    expect(await inbox.fetchInbox(actor)).toMatchObject({ messages: 50, documents: 50 });
    expect([...box.values()].filter((m) => !m.seen)).toHaveLength(1);
    expect(await inbox.fetchInbox(actor)).toMatchObject({ messages: 1, documents: 1 });
  });

  it("zählt Mails nicht freigegebener Absender nicht gegen die Obergrenze je Abruf", async () => {
    await inbox.saveInboxSettings(actor, { ...settings, allowedSenders: ["funknetz.example"] });
    const fremd = Array.from({ length: 60 }, (_, i) => ({ from: "x@fremd.example", subject: `Fremd ${i}`, messageId: `<f${i}@fremd.example>`, text: "Hallo" }));
    await deliver(...fremd, { subject: "Echt", messageId: "<echt@funknetz.example>", attachments: [{ filename: "echt.pdf", content: pdf("echt") }] });
    const result = await inbox.fetchInbox(actor);
    expect(result).toMatchObject({ messages: 1, documents: 1, rejected: 60 });
  });

  it("lässt Mails ohne möglichen Beleg ungelesen liegen, auch ohne Absenderliste, und zählt sie nicht gegen die Obergrenze", async () => {
    await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "move", archiveFolder: "Abgeholt", outboundFolder: "Ausgang" });
    const anfragen = Array.from({ length: 60 }, (_, i) => ({
      from: `kunde${i}@fremd.example`,
      subject: `Anfrage ${i}`,
      messageId: `<a${i}@fremd.example>`,
      text: "Hallo",
    }));
    await deliver(
      ...anfragen,
      {
        subject: "Nur Logo",
        messageId: "<logo@fremd.example>",
        html: '<img src="cid:logo">',
        attachments: [{ filename: "logo.png", content: Buffer.from([0x89, 0x50]), cid: "logo" }],
      },
      { subject: "Nur Word", messageId: "<word@fremd.example>", attachments: [{ filename: "Protokoll.docx", content: Buffer.from("PK") }] },
      { subject: "Echt", messageId: "<echt@funknetz.example>", attachments: [{ filename: "echt.pdf", content: pdf("echt") }] },
      // Ein Kundenportal mit unpassendem Typ und ohne Dateiendung: Haben erkennt das PDF am Inhalt
      {
        subject: "Portal",
        messageId: "<portal@funknetz.example>",
        attachments: [{ filename: "Rechnung_4711", content: pdf("portal"), contentType: "application/download" }],
      },
    );
    await deliverOut({ subject: "Bestellbestätigung", messageId: "<shop@fremd.example>", text: "Danke" });
    expect(await inbox.fetchInbox(actor)).toEqual({ messages: 2, documents: 2, duplicates: 0, skipped: 0, rejected: 0, withoutReceipt: 63 });
    expect(moved).toEqual({ "<echt@funknetz.example>": "Abgeholt", "<portal@funknetz.example>": "Abgeholt" });
    expect([...box.values()].every((m) => !m.seen)).toBe(true);
    expect([...outBox.values()].map((m) => m.seen)).toEqual([false]);
    // Von ihnen bleibt nichts im Protokoll
    expect((await sql`select message_id from inbox_messages order by message_id`).map((r) => r.message_id)).toEqual([
      "<echt@funknetz.example>",
      "<portal@funknetz.example>",
    ]);
  });

  it("lässt eine leere Absenderliste jeden Absender zu und prüft die Einträge", async () => {
    await expect(inbox.saveInboxSettings(actor, { ...settings, allowedSenders: ["zwei wörter"] })).rejects.toThrow(/ohne Leerzeichen/);
    await inbox.saveInboxSettings(actor, { ...settings, allowedSenders: [" A@B.example ", "a@b.example", ""] });
    expect((await inbox.inboxSummary()).settings?.allowedSenders).toEqual(["a@b.example"]);
    await inbox.saveInboxSettings(actor, { ...settings, allowedSenders: [] });
    await deliver({
      from: "irgendwer@fremd.example",
      subject: "Egal",
      messageId: "<egal@fremd.example>",
      attachments: [{ filename: "egal.pdf", content: pdf("egal") }],
    });
    expect(await inbox.fetchInbox(actor)).toMatchObject({ messages: 1, documents: 1, rejected: 0 });
  });

  it("weist denselben Ordner für Eingang und Ausgang ab, auch in anderer Schreibweise", async () => {
    await expect(inbox.saveInboxSettings(actor, { ...settings, outboundFolder: "Belege" })).rejects.toThrow(/verschieden/);
    await expect(inbox.saveInboxSettings(actor, { ...settings, folder: "INBOX", outboundFolder: "inbox" })).rejects.toThrow(/verschieden/);
    await inbox.saveInboxSettings(actor, { ...settings, outboundFolder: "Ausgang" });
  });

  describe("Ordner für Ausgangsrechnungen (#660)", () => {
    const rechnung = (n: string, extra: Partial<Mail> = {}): Mail => ({
      subject: `Rechnung ${n}`,
      messageId: `<${n}@shop.example>`,
      attachments: [{ filename: `${n}.pdf`, content: pdf(n) }],
      ...extra,
    });

    it("liest auch den Ausgangsordner und legt die PDFs als wartende Ausgangsrechnungen ab, nicht als Beleg", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, outboundFolder: "Ausgang" });
      expect((await inbox.inboxSummary()).settings).toMatchObject({ outboundFolder: "Ausgang" });
      await deliverOut(rechnung("RE-1"));
      const result = await inbox.fetchInbox(actor);
      expect(folders).toEqual(["Belege", "Ausgang"]);
      expect(result).toMatchObject({ messages: 1, documents: 0, outgoing: 1 });
      expect([...outBox.values()].every((m) => m.seen)).toBe(true);
      expect(await sql`select 1 from documents`).toHaveLength(0);
      const waiting = await sql`select filename, sender, subject, status from inbox_outgoing`;
      expect(waiting.map((r) => ({ ...r }))).toEqual([
        { filename: "RE-1.pdf", sender: "Funknetz <rechnung@funknetz.example>", subject: "Rechnung RE-1", status: "offen" },
      ]);
      const log = await sql`select direction from inbox_messages`;
      expect(log.map((r) => r.direction)).toEqual(["ausgang"]);
      expect((await ausgang.listOutgoing()).map((r) => r.filename)).toEqual(["RE-1.pdf"]);
    });

    it("eine Ausgangsrechnung aus dem Postfach steht mit Herkunft email da, nicht als REST-API (#297)", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, outboundFolder: "Ausgang" });
      await deliverOut(rechnung("RE-H"));
      await inbox.fetchInbox(actor);
      expect((await ausgang.listOutgoing()).map((r) => ({ filename: r.filename, herkunft: r.herkunft, angaben: r.angaben }))).toEqual([
        { filename: "RE-H.pdf", herkunft: "email", angaben: null },
      ]);
    });

    it("ohne Ausgangsordner wird nur der Eingangsordner gelesen", async () => {
      await inbox.saveInboxSettings(actor, settings);
      await deliverOut(rechnung("RE-2"));
      expect(await inbox.fetchInbox(actor)).not.toHaveProperty("outgoing");
      expect(folders).toEqual(["Belege"]);
      expect(await sql`select 1 from inbox_outgoing`).toHaveLength(0);
    });

    it("bietet dieselbe Datei nicht zweimal an und zählt sie als vorhanden, auch nach dem Verwerfen", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, outboundFolder: "Ausgang" });
      await deliverOut(rechnung("RE-3"), rechnung("RE-3", { subject: "Nochmal", messageId: "<again@shop.example>" }));
      expect(await inbox.fetchInbox(actor)).toMatchObject({ messages: 2, outgoing: 1, duplicates: 1 });
      const [eintrag] = await ausgang.listOutgoing();
      await ausgang.discardOutgoing(actor, eintrag!.id);
      expect(await ausgang.listOutgoing()).toHaveLength(0);
      await deliverOut(rechnung("RE-3", { subject: "Und noch einmal", messageId: "<third@shop.example>" }));
      expect(await inbox.fetchInbox(actor)).toMatchObject({ outgoing: 0, duplicates: 1 });
      expect(await ausgang.listOutgoing()).toHaveLength(0);
    });

    it("überspringt Anhänge, die kein PDF sind", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, outboundFolder: "Ausgang" });
      await deliverOut(
        rechnung("RE-4", { attachments: [{ filename: "Foto.png", content: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]) }] }),
      );
      expect(await inbox.fetchInbox(actor)).toMatchObject({ messages: 1, outgoing: 0, skipped: 1 });
      expect(await ausgang.listOutgoing()).toHaveLength(0);
    });

    it("hält die Mails im Ausgangsordner nach dem Verschieben oder Löschen nur, wenn die Datei abgelegt ist", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, outboundFolder: "Ausgang", afterFetch: "move", archiveFolder: "Erledigt" });
      await deliverOut(rechnung("RE-5"));
      await inbox.fetchInbox(actor);
      expect(moved["<RE-5@shop.example>"]).toBe("Erledigt");
      await inbox.saveInboxSettings(actor, { ...settings, outboundFolder: "Ausgang", afterFetch: "delete" });
      await deliverOut(rechnung("RE-6"));
      await inbox.fetchInbox(actor);
      expect(outBox.size).toBe(0);
    });

    it("scheitert der Ausgangsordner, wird der Eingangsordner trotzdem abgerufen und der Fehler genannt", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, outboundFolder: "Ausgang" });
      failFolder = "Ausgang";
      await deliver({ subject: "RE-7", messageId: "<re-7@funknetz.example>", attachments: [{ filename: "RE-7.pdf", content: pdf("RE-7") }] });
      await expect(inbox.fetchInbox(actor)).rejects.toThrow(/Ausgangsordner „Ausgang“/);
      expect(await sql`select 1 from documents`).toHaveLength(1);
    });

    it("meldet den Fehler des Mailservers in einer Zeile", async () => {
      await inbox.saveInboxSettings(actor, settings);
      inbox.setInboxConnectorForTests(async () => {
        throw new Error("NO\u0085Mailbox\u2028existiert nicht");
      });
      try {
        // runJob in scheduler.ts schreibt diesen Fehler ins Server-Log
        await expect(inbox.fetchInbox(actor)).rejects.toThrow(/^Abruf fehlgeschlagen: NO Mailbox existiert nicht$/);
      } finally {
        inbox.setInboxConnectorForTests(memory);
      }
      expect((await inbox.inboxSummary()).settings?.lastError).toBe("NO Mailbox existiert nicht");
    });

    it("ruft mit einem alten Ordnernamen mit Zeilenumbruch nicht ab und nennt ihn nicht im Fehler", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, outboundFolder: "Ausgang" });
      // So gespeichert, bevor die Einstellungen Steuerzeichen ablehnten
      await sql`update inbox_settings set outbound_folder = ${"Aus\ngang"}`;
      await expect(inbox.fetchInbox(actor)).rejects.toThrow(/^Abruf fehlgeschlagen: Bitte den Zugang zum Belegpostfach und die Ordner prüfen\.$/);
    });

    it("legt eine Mail mit derselben Message-ID im Eingangs- und im Ausgangsordner in beiden Ordnern ab", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, outboundFolder: "Ausgang", afterFetch: "delete" });
      const mail = rechnung("RE-9", { messageId: "<gleich@shop.example>" });
      await deliver(mail);
      await deliverOut({ ...mail, attachments: [{ filename: "RE-9-aus.pdf", content: pdf("RE-9-aus") }] });
      await inbox.fetchInbox(actor);
      expect(await sql`select 1 from documents`).toHaveLength(1);
      expect((await ausgang.listOutgoing()).map((r) => r.filename)).toEqual(["RE-9-aus.pdf"]);
    });

    it("lässt eine Ausgangsrechnung nur einmal übernehmen und meldet einen unbekannten Eintrag", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, outboundFolder: "Ausgang" });
      await deliverOut(rechnung("RE-10"));
      await inbox.fetchInbox(actor);
      const [eintrag] = await ausgang.listOutgoing();
      await sql`update inbox_outgoing set status = 'uebernommen' where id = ${eintrag!.id}`;
      await expect(ausgang.markOutgoingAdopted(actor, eintrag!.id, "00000000-0000-4000-8000-000000000001")).rejects.toThrow(/wartet nicht mehr/);
      await expect(ausgang.assertOutgoingOpen(eintrag!.id)).rejects.toThrow(/wartet nicht mehr/);
      await expect(ausgang.markOutgoingAdopted(actor, "00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000001")).rejects.toThrow(
        /wartet nicht mehr/,
      );
    });

    it("merkt sich die übernommene Rechnung und bietet die Datei danach nicht mehr an", async () => {
      await inbox.saveInboxSettings(actor, { ...settings, outboundFolder: "Ausgang" });
      await deliverOut(rechnung("RE-8"));
      await inbox.fetchInbox(actor);
      const [eintrag] = await ausgang.listOutgoing();
      const { bytes } = await ausgang.outgoingFile(eintrag!.id);
      expect(Buffer.from(bytes).equals(pdf("RE-8"))).toBe(true);
      await sql`update inbox_outgoing set status = 'uebernommen'`;
      await expect(ausgang.outgoingFile(eintrag!.id)).rejects.toThrow(/wartet nicht mehr/);
    });
  });

  it("holt eine nach nachträglicher Freigabe gescheiterte Mail beim nächsten Versuch unter eigenem Schlüssel nach", async () => {
    await inbox.saveInboxSettings(actor, { ...settings, allowedSenders: ["lieferant.example"] });
    await deliver({
      from: "x@fremd.example",
      subject: "Fremd",
      messageId: "<fremd@fremd.example>",
      attachments: [{ filename: "kaputt.pdf", content: pdf("kaputt") }],
    });
    expect(await inbox.fetchInbox(actor)).toMatchObject({ messages: 0, rejected: 1 });
    await inbox.saveInboxSettings(actor, { ...settings, allowedSenders: ["fremd.example"] });
    expect(await kaputtAblehnen(() => inbox.fetchInbox(actor))).toMatchObject({ messages: 1, documents: 0, skipped: 1, rejected: 0 });
    const logs = await sql`select message_id, skipped from inbox_messages where message_id like '<fremd@fremd.example>%' order by created_at`;
    expect(logs.map((r) => [r.message_id, r.skipped[0].split(":")[0]])).toEqual([["<fremd@fremd.example>", "Verarbeitung fehlgeschlagen"]]);
    // Ursache behoben, wieder ungelesen: der zweite Versuch kommt unter einem eigenen Schlüssel ins Protokoll
    box.get(1)!.seen = false;
    expect(await inbox.fetchInbox(actor)).toMatchObject({ messages: 1, documents: 1 });
    expect(await sql`select 1 from inbox_messages where message_id like '<fremd@fremd.example>%'`).toHaveLength(2);
  });

  it("protokolliert eine Änderung nur der Absenderfreigabe, des Ausgangsordners oder des Verhaltens nach dem Abruf", async () => {
    await inbox.saveInboxSettings(actor, settings);
    const max = Number((await sql`select coalesce(max(id), 0) as max from audit_log`)[0]!.max);
    await sql`update inbox_settings set allowed_senders = '{a.example}'`;
    await sql`update inbox_settings set outbound_folder = 'Ausgang'`;
    await sql`update inbox_settings set after_fetch = 'delete'`;
    await sql`update inbox_settings set archive_folder = 'Archiv'`;
    const audit = await sql`select action, new_value from audit_log where table_name = 'inbox_settings' and id > ${max} order by id`;
    expect(audit.map((r) => r.action)).toEqual(["UPDATE", "UPDATE", "UPDATE", "UPDATE"]);
    expect(audit[2]!.new_value).toMatchObject({ after_fetch: "delete" });
    expect(audit[3]!.new_value).toMatchObject({ archive_folder: "Archiv" });
    expect(audit[0]!.new_value).toMatchObject({ allowed_senders: ["a.example"] });
    expect(audit[1]!.new_value).toMatchObject({ outbound_folder: "Ausgang" });
    expect(audit[1]!.new_value).not.toHaveProperty("ciphertext");
  });

  it("schreibt Ablegen und Verwerfen einer Ausgangsrechnung ins Audit-Log und sperrt TRUNCATE (#660)", async () => {
    await inbox.saveInboxSettings(actor, { ...settings, outboundFolder: "Ausgang" });
    await deliverOut({ subject: "Rechnung AU-1", attachments: [{ filename: "AU-1.pdf", content: pdf("audit") }] });
    await inbox.fetchInbox(actor);
    const [eintrag] = await ausgang.listOutgoing();
    await ausgang.discardOutgoing("pruefer", eintrag!.id);
    const protokoll = await sql`select action, actor from audit_log where table_name = 'inbox_outgoing' and row_id = ${eintrag!.id} order by id`;
    expect(protokoll.map((z) => [z.action, z.actor])).toEqual([
      ["INSERT", actor],
      ["UPDATE", "pruefer"],
    ]);
    await expect(sql`truncate inbox_outgoing`).rejects.toThrow(/darf nicht geleert werden|darf nur ergänzt werden/);
  });
});
