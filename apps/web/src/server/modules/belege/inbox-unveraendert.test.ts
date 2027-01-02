import nodemailer from "nodemailer";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { Connector } from "./inbox-imap.ts";

/** Zahl der Abfragen der App */
const zaehler = vi.hoisted(() => ({ abfragen: 0 }));
vi.mock("postgres", async (importOriginal) => {
  const { default: original } = await importOriginal<typeof import("postgres")>();
  const verbinden = (url: string, optionen: postgres.Options<Record<string, postgres.PostgresType>>) =>
    original(url, { ...optionen, debug: () => void zaehler.abfragen++ });
  return { default: Object.assign(verbinden, original) };
});

/** „Unverändert lassen“ (#3697): Die Mail bleibt ungelesen im Ordner, der nächste Lauf erkennt sie am Abrufprotokoll */
describe.skipIf(!testDatabaseUrl)("Belege per E-Mail: Mail unverändert lassen (Postgres)", () => {
  let inbox: typeof import("./inbox.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  type Mail = { source: Buffer; seen: boolean; tooLarge?: boolean; umschlag?: string | undefined };
  let ordner: Record<string, Map<number, Mail>>;
  /** Geladene Mails und jede Änderung im Postfach, in der Reihenfolge der Aufrufe */
  let geladen: string[];
  let geaendert: string[];

  const composer = nodemailer.createTransport({ streamTransport: true, buffer: true });
  const pdf = (text: string) => Buffer.from(`%PDF-1.4\n% ${text}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`);
  const liefern = async (ziel: string, name: string, extra: { id?: string | null; umschlag?: string | undefined; datei?: string | undefined } = {}) => {
    const { message } = await composer.sendMail({
      from: "Funknetz <rechnung@funknetz.example>",
      to: "belege@mustermann.example",
      subject: name,
      messageId: `<${name}@funknetz.example>`,
      attachments: [{ filename: extra.datei ?? `${name}.pdf`, content: pdf(name) }],
    });
    const quelle = (message as Buffer).toString("latin1");
    // id: andere Schreibweise der Message-ID in der Mail, null: gar keine
    const source = extra.id === undefined ? quelle : quelle.replace(/^Message-ID: .*\r\n/m, extra.id === null ? "" : `Message-ID: ${extra.id}\r\n`);
    const mails = ordner[ziel]!;
    mails.set(mails.size + 1, { source: Buffer.from(source, "latin1"), seen: false, umschlag: extra.umschlag });
  };
  const connector: Connector = async (_settings, _password, folder) => {
    const mails = ordner[folder]!;
    const betreff = (uid: number) =>
      mails
        .get(uid)!
        .source.toString("latin1")
        .match(/^Subject: (.*)\r\n/m)![1]!;
    return {
      unseen: async () => [...mails].filter(([, m]) => !m.seen).map(([uid]) => uid),
      envelopes: async function* (uids) {
        for (const uid of uids) {
          // Wie der Umschlag vom Server: der Wert der Kopfzeile, ohne ihn zu ergänzen
          const { source, umschlag } = mails.get(uid)!;
          const messageId = umschlag ?? source.toString("latin1").match(/^Message-ID: (.*)\r\n/m)?.[1];
          yield { uid, sender: "rechnung@funknetz.example", receiptAttachment: true, messageId };
        }
      },
      source: async (uid) => {
        geladen.push(betreff(uid));
        const { source, tooLarge = false } = mails.get(uid)!;
        return { bytes: tooLarge ? source.subarray(0, source.indexOf("\r\n\r\n") + 4) : source, tooLarge };
      },
      markSeen: async (uid) => {
        geaendert.push(`gelesen ${betreff(uid)}`);
        mails.get(uid)!.seen = true;
      },
      move: async (uid) => void geaendert.push(`verschoben ${betreff(uid)}`),
      remove: async (uid) => {
        geaendert.push(`gelöscht ${betreff(uid)}`);
        mails.delete(uid);
      },
      close: async () => {},
    };
  };

  const settings = { host: "imap.example.com", port: 993, secure: true, username: "belege@mustermann.example", password: "geheim", folder: "Belege" };
  const einstellen = (afterFetch: "keep" | "seen" | "delete" = "keep") =>
    inbox.saveInboxSettings(actor, { ...settings, outboundFolder: "Ausgang", afterFetch });
  const abrufen = async () => {
    geladen = [];
    return inbox.fetchInbox(actor);
  };
  const anzahl = async (tabelle: "documents" | "inbox_messages" | "inbox_outgoing") => Number((await sql`select count(*) from ${sql(tabelle)}`)[0]!.count);
  /** Lässt das Ablegen jeder Datei „kaputt….pdf“ in der Datenbank scheitern, solange `run` läuft */
  const kaputtAblehnen = async (run: () => Promise<unknown>, name = "test_kaputt") => {
    await sql`alter table documents add constraint ${sql(name)} check (filename not like 'kaputt%')`;
    try {
      await run();
    } finally {
      await sql`alter table documents drop constraint ${sql(name)}`;
    }
  };

  beforeAll(async () => {
    sql = await setupTestDb();
    inbox = await import("./inbox.ts");
    inbox.setInboxConnectorForTests(connector);
  }, 30_000);
  afterAll(async () => {
    inbox.setInboxConnectorForTests(null);
    await sql?.end();
  });
  beforeEach(async () => {
    ordner = { Belege: new Map(), Ausgang: new Map() };
    geladen = [];
    geaendert = [];
    await leeren(sql)`truncate inbox_messages, inbox_outgoing, inbox_settings, document_amounts, documents cascade`;
  });

  it.each(["Fri, 1 Jan 12026 00:00:00 +0000", "0000-01-01T00:00:00Z", "-000001-01-01T00:00:00Z"])(
    "legt eine Mail ab, deren Datum die Datenbank nicht kennt, und holt die Mails danach: %s",
    async (datum) => {
      await einstellen("seen");
      for (const ziel of ["Belege", "Ausgang"]) {
        await liefern(ziel, `${ziel}-1`);
        const mail = ordner[ziel]!.get(1)!;
        mail.source = Buffer.from(mail.source.toString("latin1").replace(/^Date: .*\r\n/m, `Date: ${datum}\r\n`), "latin1");
        await liefern(ziel, `${ziel}-2`);
      }
      expect(await abrufen()).toMatchObject({ messages: 4, documents: 2, outgoing: 2, skipped: 0 });
      expect((await sql`select subject from inbox_messages where received_at is null order by subject`).map((row) => row.subject)).toEqual([
        "Ausgang-1",
        "Belege-1",
      ]);
    },
  );

  it("erkennt eine Mail wieder, deren Message-ID beim Kürzen mitten in einem Emoji endet", async () => {
    await einstellen();
    const id = `<${"😀".repeat(600)}@funknetz.example>`;
    await liefern("Belege", "Emoji", { id: Buffer.from(id).toString("latin1"), umschlag: id });
    expect(await abrufen()).toMatchObject({ messages: 1, documents: 1 });
    expect(await abrufen()).toMatchObject({ messages: 0 });
    expect(geladen).toEqual([]);
  });

  it("legt die Anhänge beider Ordner ab, ändert im Postfach nichts und lädt die Mails beim nächsten Lauf nicht noch einmal", async () => {
    await einstellen();
    await liefern("Belege", "Mai");
    await liefern("Ausgang", "RE-1");
    expect(await abrufen()).toMatchObject({ messages: 2, documents: 1, outgoing: 1 });
    expect(geladen).toEqual(["Mai", "RE-1"]);

    await liefern("Belege", "Juni");
    expect(await abrufen()).toMatchObject({ messages: 1, documents: 1, duplicates: 0, skipped: 0, rejected: 0 });
    expect(geladen).toEqual(["Juni"]);
    expect(await abrufen()).toMatchObject({ messages: 0, documents: 0 });
    expect(geladen).toEqual([]);

    expect(geaendert).toEqual([]);
    expect([...ordner.Belege!.values(), ...ordner.Ausgang!.values()].map((m) => m.seen)).toEqual([false, false, false]);
    expect([await anzahl("documents"), await anzahl("inbox_outgoing"), await anzahl("inbox_messages")]).toEqual([2, 1, 3]);
  });

  it("legt Anhänge ohne Richtungszeichen im Namen ab und mit der Endung ihres Inhalts", async () => {
    await einstellen();
    await liefern("Belege", "Eingang", { datei: "Rechnung\u202efdp.hta" });
    await liefern("Ausgang", "Ausgang", { datei: "RE-1\u202efdp.hta" });
    expect(await abrufen()).toMatchObject({ documents: 1, outgoing: 1 });
    expect(await sql`select filename from documents union all select filename from inbox_outgoing`).toEqual([
      { filename: "Rechnungfdp.hta.pdf" },
      { filename: "RE-1fdp.hta.pdf" },
    ]);
  });

  it("holt dieselbe Mail aus dem Ausgangsordner, auch wenn sie im Eingang schon abgelegt ist", async () => {
    await einstellen();
    await liefern("Belege", "Kopie");
    await abrufen();
    await liefern("Ausgang", "Kopie");
    expect(await abrufen()).toMatchObject({ messages: 1, outgoing: 1 });
    await abrufen();
    expect(geladen).toEqual([]);
  });

  it("rechnet abgelegte Mails nicht zu den 50 je Lauf", async () => {
    await einstellen();
    for (let n = 1; n <= 53; n++) await liefern("Belege", `Mail-${n}`);
    expect((await abrufen()).documents).toBe(50);
    expect((await abrufen()).documents).toBe(3);
    expect(geladen).toEqual(["Mail-51", "Mail-52", "Mail-53"]);
  }, 60_000);

  it("findet unter Hunderten liegen gebliebener Mails die neuen, jede einmal, auch wenn eine scheitert", async () => {
    await einstellen();
    for (let n = 1; n <= 402; n++) await liefern("Belege", `Mail-${n}`, { datei: n === 1 ? "kaputt.pdf" : undefined });
    // Alle außer der ersten und der letzten sind schon abgelegt
    await sql`insert into inbox_messages (message_id, sender, subject) select '<Mail-' || n || '@funknetz.example>', '', '' from generate_series(2, 401) n`;
    await kaputtAblehnen(async () => expect(await abrufen()).toMatchObject({ messages: 2, documents: 1, skipped: 1 }));
    expect(geladen).toEqual(["Mail-1", "Mail-402"]);
  }, 60_000);

  it("fragt das Protokoll nicht für jede liegen gebliebene Mail einzeln", async () => {
    await einstellen();
    await sql`insert into inbox_messages (message_id, sender, subject) select '<Mail-' || n || '@funknetz.example>', '', '' from generate_series(1, 150) n`;
    const abfragen = async () => {
      zaehler.abfragen = 0;
      await abrufen();
      return zaehler.abfragen;
    };
    await liefern("Belege", "Mail-1");
    const eine = await abfragen();
    expect(eine).toBeGreaterThan(0);
    for (let n = 2; n <= 150; n++) await liefern("Belege", `Mail-${n}`);
    expect(await abfragen()).toBe(eine);
    expect(geladen).toEqual([]);
  });

  it("lädt auch eine zu große Mail und eine mit unbrauchbarem Anhang nur einmal", async () => {
    await einstellen();
    await liefern("Belege", "Riesig");
    ordner.Belege!.get(1)!.tooLarge = true;
    await liefern("Belege", "Leer");
    const leer = ordner.Belege!.get(2)!;
    leer.source = Buffer.from(
      leer.source.toString("latin1").replace(pdf("Leer").toString("base64").slice(0, 8), Buffer.from("keinPD").toString("base64")),
      "latin1",
    );
    expect(await abrufen()).toMatchObject({ messages: 2, documents: 0, skipped: 2 });
    await abrufen();
    expect(geladen).toEqual([]);
    expect(geaendert).toEqual([]);
  });

  it("erkennt eine Message-ID auch ohne spitze Klammern vor dem Laden", async () => {
    await einstellen();
    await liefern("Belege", "Ohne-Klammern", { id: "ohne-klammern@funknetz.example" });
    await abrufen();
    await abrufen();
    expect(geladen).toEqual([]);
  });

  it("erkennt eine kodierte Message-ID (RFC 2047) vor dem Laden", async () => {
    await einstellen();
    await liefern("Belege", "Kodiert", { id: "=?utf-8?q?=3Ckodiert=40funknetz=2Eexample=3E?=" });
    await abrufen();
    await abrufen();
    expect(geladen).toEqual([]);
  });

  it.each(["seen", "keep"] as const)("holt mit „%s“ die übrigen Mails, auch wenn die Message-ID einer Mail zu groß zum Lesen ist", async (afterFetch) => {
    await einstellen(afterFetch);
    await liefern("Belege", "Riesig", { id: `<${"a".repeat(1_100_000)}@funknetz.example>` });
    await liefern("Belege", "Mai");
    expect(await abrufen()).toMatchObject({ messages: 2, documents: 1, skipped: 1 });
    await liefern("Belege", "Juni");
    expect(await abrufen()).toMatchObject({ documents: 1 });
    expect(await anzahl("inbox_messages")).toBe(3);
  });

  it("hält sich mit Mails ohne Message-ID nicht auf: sie werden geladen, zählen aber nicht zu den 50", async () => {
    await einstellen();
    for (let n = 1; n <= 50; n++) await liefern("Belege", `Ohne-ID-${n}`, { id: null });
    expect((await abrufen()).documents).toBe(50);
    await liefern("Belege", "Neu");
    expect(await abrufen()).toMatchObject({ messages: 1, documents: 1 });
    expect(await anzahl("inbox_messages")).toBe(51);
    expect(geaendert).toEqual([]);
  }, 60_000);

  it("lässt eine gescheiterte Mail unverändert, versucht sie erneut und protokolliert denselben Fehler nur einmal", async () => {
    await einstellen();
    await liefern("Belege", "Schaden", { datei: "kaputt.pdf" });
    await kaputtAblehnen(async () => {
      expect(await abrufen()).toMatchObject({ messages: 1, documents: 0, skipped: 1 });
      expect(await abrufen()).toMatchObject({ messages: 1, documents: 0, skipped: 1 });
    });
    expect(geladen).toEqual(["Schaden"]);
    expect(await anzahl("inbox_messages")).toBe(1);
    expect((await sql`select skipped from inbox_messages`)[0]!.skipped[0]).toMatch(/^Verarbeitung fehlgeschlagen: .*test_kaputt/);

    expect(await abrufen()).toMatchObject({ messages: 1, documents: 1, skipped: 0 });
    expect(await anzahl("inbox_messages")).toBe(2);
    await abrufen();
    expect(geladen).toEqual([]);
    expect(geaendert).toEqual([]);
  });

  it("protokolliert einen anderen Fehler derselben Mail, und mit „Als gelesen markieren“ weiter jeden Versuch", async () => {
    await einstellen();
    await liefern("Belege", "Schaden", { datei: "kaputt.pdf" });
    await kaputtAblehnen(abrufen);
    await kaputtAblehnen(abrufen, "test_anders");
    expect((await sql`select skipped[1] as grund from inbox_messages order by created_at`).map((row) => row.grund)).toEqual([
      expect.stringContaining("test_kaputt"),
      expect.stringContaining("test_anders"),
    ]);
    await einstellen("seen");
    await kaputtAblehnen(abrufen, "test_anders");
    expect(await anzahl("inbox_messages")).toBe(3);
  });

  it("protokolliert auch wechselnde Fehler nur je einmal", async () => {
    await einstellen();
    await liefern("Belege", "Schaden", { datei: "kaputt.pdf" });
    for (const name of ["test_erster", "test_zweiter", "test_zweiter", "test_erster"]) await kaputtAblehnen(abrufen, name);
    expect(await anzahl("inbox_messages")).toBe(2);
  });

  it("erkennt denselben Fehler, auch wenn eine zufällige Kennung oder eine andere Zahl im Text steht", async () => {
    await einstellen();
    await liefern("Belege", "Schaden", { datei: "kaputt.pdf" });
    // Wie der Name der Zwischendatei beim Speichern: „<Hash>.<12 Hex-Zeichen>.tmp“
    for (const kennung of ["1f0c9b7a42de", "a93b5510cc07", "4711"]) await kaputtAblehnen(abrufen, `test_${kennung}`);
    expect(geladen).toEqual(["Schaden"]);
    expect(await anzahl("inbox_messages")).toBe(1);
  });

  it.each([
    ["ohne Message-ID", () => ({ id: null })],
    // Etwa bei doppelter Kopfzeile
    ["mit anderer Message-ID im Umschlag", (n: number) => ({ umschlag: `<Umschlag-${n}@funknetz.example>` })],
  ])(
    "kommt auch an gescheiterten Mails %s vorbei",
    async (_fall, extra) => {
      await einstellen();
      for (let n = 1; n <= 50; n++) await liefern("Belege", `Schaden-${n}`, { datei: `kaputt-${n}.pdf`, ...extra(n) });
      await kaputtAblehnen(async () => {
        expect((await abrufen()).skipped).toBe(50);
        await liefern("Belege", "Neu", { id: null });
        expect((await abrufen()).documents).toBe(1);
      });
    },
    60_000,
  );

  it("versucht gescheiterte Mails erst nach den neuen, damit sie keine aufhalten", async () => {
    await einstellen();
    for (let n = 1; n <= 50; n++) await liefern("Belege", `Schaden-${n}`, { datei: `kaputt-${n}.pdf` });
    await kaputtAblehnen(async () => {
      await abrufen();
      await liefern("Belege", "Neu");
      expect((await abrufen()).documents).toBe(1);
    });
    expect(geladen[0]).toBe("Neu");
    expect(geladen).toHaveLength(50);
  }, 60_000);

  it("versucht gescheiterte Mails auch dann erst nach den neuen, wenn Hunderte abgelegte dazwischen liegen", async () => {
    await einstellen();
    for (let n = 1; n <= 50; n++) await liefern("Belege", `Schaden-${n}`, { datei: `kaputt-${n}.pdf` });
    await kaputtAblehnen(async () => {
      await abrufen();
      for (let n = 1; n <= 200; n++) await liefern("Belege", `Mail-${n}`);
      await sql`insert into inbox_messages (message_id, sender, subject) select '<Mail-' || n || '@funknetz.example>', '', '' from generate_series(1, 200) n`;
      await liefern("Belege", "Neu");
      expect((await abrufen()).documents).toBe(1);
    });
    expect(geladen[0]).toBe("Neu");
  }, 60_000);

  it("wendet eine später gewählte andere Einstellung auch auf die liegen gebliebenen Mails an", async () => {
    await einstellen();
    await liefern("Belege", "Mai");
    await liefern("Belege", "Juni");
    await abrufen();
    await einstellen("delete");
    expect(await abrufen()).toMatchObject({ messages: 0 });
    expect(geaendert).toEqual(["gelöscht Mai", "gelöscht Juni"]);
    expect(await anzahl("documents")).toBe(2);
  });

  it("holt nach dem Umstellen neue Mails zuerst und räumt mit dem Rest der 50 die liegen gebliebenen auf", async () => {
    await einstellen();
    await sql`insert into inbox_messages (message_id, sender, subject) select '<Mail-' || n || '@funknetz.example>', '', '' from generate_series(1, 60) n`;
    for (let n = 1; n <= 60; n++) await liefern("Belege", `Mail-${n}`);
    await liefern("Belege", "Neu");
    await einstellen("seen");
    expect(await abrufen()).toMatchObject({ messages: 1, documents: 1 });
    expect(geladen[0]).toBe("Neu");
    expect(geaendert).toHaveLength(50);
    await abrufen();
    expect([...ordner.Belege!.values()].filter((mail) => !mail.seen)).toHaveLength(0);
  }, 60_000);

  it("holt nach dem Umstellen auf „Unverändert lassen“ nichts zweimal, was vorher schon abgelegt war", async () => {
    await einstellen("seen");
    await liefern("Belege", "Mai");
    await abrufen();
    ordner.Belege!.get(1)!.seen = false;
    await einstellen("keep");
    expect((await abrufen()).messages).toBe(0);
    expect(geladen).toEqual([]);
    expect(geaendert).toEqual(["gelesen Mai"]);
  });

  it("speichert die Auswahl ohne Zielordner", async () => {
    await inbox.saveInboxSettings(actor, { ...settings, afterFetch: "keep", archiveFolder: "Archiv" });
    expect((await inbox.inboxSummary()).settings).toMatchObject({ afterFetch: "keep", archiveFolder: null });
  });
});
