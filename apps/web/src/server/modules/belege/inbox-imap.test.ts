import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageStructureObject } from "imapflow";

/** Gemockter ImapFlow: nur die Fähigkeiten, die der Server meldet, und was der Adapter danach aufruft */
const state = {
  capabilities: new Map<string, boolean>(),
  calls: [] as string[],
  /** Mails, die es beim Abruf nicht mehr gibt */
  gone: new Set<number>(),
  /** Mails, deren Struktur der Server nicht liefert (FETCH mit BODYSTRUCTURE scheitert) */
  broken: new Set<number>(),
  /** Weitere FETCH-Zeilen in der Antwort: ungefragte (RFC 9051, 5.2) oder der Rest einer auf mehrere Zeilen verteilten Antwort */
  extra: [] as object[],
  head: (_uid: number): object => ({}),
};

/** Wie imapflow: die Antwort des Servers steht am Fehler */
const refused = () => Object.assign(new Error("Command failed"), { serverResponseCode: "SERVERBUG", responseText: "Antwort des Servers" });

vi.mock("imapflow", () => ({
  ImapFlow: class {
    capabilities = state.capabilities;
    async connect() {
      state.calls.push("connect");
    }
    async getMailboxLock() {
      state.calls.push("lock");
      return { release: () => {} };
    }
    async logout() {
      state.calls.push("logout");
    }
    async fetchAll(uids: number[], query: Record<string, boolean>, options: { uid?: boolean }) {
      state.calls.push(`fetchAll ${uids[0]}-${uids.at(-1)} ${Object.keys(query).join(",")}${options.uid ? " uid" : ""}`);
      if (query.bodyStructure && uids.some((uid) => state.broken.has(uid))) throw refused();
      return [...uids.filter((uid) => !state.gone.has(uid)).map((uid) => ({ uid, ...state.head(uid) })), ...state.extra];
    }
    async fetchOne(uid: string, query: Record<string, boolean>) {
      state.calls.push(`fetchOne ${uid} ${Object.keys(query).join(",")}`);
      if (query.bodyStructure && state.broken.has(Number(uid))) throw refused();
      if (state.gone.has(Number(uid))) return false;
      const { bodyStructure, ...rest } = state.head(Number(uid)) as { bodyStructure?: unknown };
      return { uid: Number(uid), ...rest, ...(query.bodyStructure ? { bodyStructure } : {}) };
    }
  },
}));

const { imapConnect, imapOptions, InboxError, mayCarryReceipt } = await import("./inbox-imap.ts");

const settings = (afterFetch: "seen" | "move" | "delete" | "keep") =>
  ({ host: "imap.example.com", port: 993, secure: true, username: "u", afterFetch }) as Parameters<typeof imapConnect>[0];

describe("IMAP: gezielt löschen und verschieben (RFC 4315)", () => {
  beforeEach(() => {
    state.capabilities = new Map();
    state.calls = [];
  });

  it.each([
    ["delete", []],
    ["delete", ["MOVE"]],
    ["move", []],
  ] as const)("meldet „%s“ bei den Fähigkeiten %j vor dem Öffnen des Ordners", async (afterFetch, caps) => {
    state.capabilities = new Map(caps.map((cap) => [cap, true]));
    await expect(imapConnect(settings(afterFetch), "pw", "Belege")).rejects.toBeInstanceOf(InboxError);
    expect(state.calls).toEqual(["connect", "logout"]);
  });

  it.each([
    ["delete", ["UIDPLUS"]],
    ["move", ["MOVE"]],
    ["move", ["UIDPLUS"]],
    ["seen", []],
    ["keep", []],
  ] as const)("lässt „%s“ bei den Fähigkeiten %j zu", async (afterFetch, caps) => {
    state.capabilities = new Map(caps.map((cap) => [cap, true]));
    const connection = await imapConnect(settings(afterFetch), "pw", "Belege");
    await connection.close();
    expect(state.calls).toEqual(["connect", "lock", "logout"]);
  });
});

describe("imapOptions", () => {
  it("verlangt bei IMAP ohne TLS (Port 143) STARTTLS, damit das Passwort nie im Klartext läuft", () => {
    const base = { host: "imap.example.de", username: "belege" };
    expect(imapOptions({ ...base, port: 143, secure: false }, "geheim")).toMatchObject({ secure: false, doSTARTTLS: true });
    // Mit TLS von Anfang an (Port 993) darf doSTARTTLS nicht gesetzt sein: imapflow lehnt beides zusammen ab
    const tls = imapOptions({ ...base, port: 993, secure: true }, "geheim");
    expect(tls).toMatchObject({ secure: true });
    expect(tls.doSTARTTLS).toBeUndefined();
  });
});

describe("mayCarryReceipt: kann die Mail laut BODYSTRUCTURE einen Beleg enthalten?", () => {
  const text = { type: "text/plain" };
  const html = { type: "text/html" };
  const mixed = (...childNodes: MessageStructureObject[]): MessageStructureObject => ({ type: "multipart/mixed", childNodes });
  const alternative = { type: "multipart/alternative", childNodes: [text, html] };
  const logo = { type: "image/png", id: "<logo@absender.example>", disposition: "inline", dispositionParameters: { filename: "logo.png" } };

  it.each<[string, MessageStructureObject | undefined, boolean]>([
    ["nur Text", text, false],
    ["Text und HTML", alternative, false],
    ["HTML mit eingebettetem Logo", { type: "multipart/related", childNodes: [html, logo] }, false],
    [
      "eingebettetes Bild ohne Content-ID in multipart/related, aber inline",
      { type: "multipart/related", childNodes: [html, { type: "image/jpeg", disposition: "inline" }] },
      false,
    ],
    ["Bild inline, ohne multipart/related", mixed(text, { type: "image/jpeg", disposition: "inline" }), false],
    [
      "Word-Datei",
      mixed(text, {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        disposition: "attachment",
        dispositionParameters: { filename: "Protokoll.docx" },
      }),
      false,
    ],
    ["ZIP", mixed(text, { type: "application/zip", disposition: "attachment" }), false],
    ["Tabelle (OpenDocument)", mixed(text, { type: "application/vnd.oasis.opendocument.spreadsheet", disposition: "attachment" }), false],
    [
      "signierte Mail ohne Anhang (S/MIME)",
      { type: "multipart/signed", childNodes: [alternative, { type: "application/pkcs7-signature", disposition: "attachment" }] },
      false,
    ],
    [
      "signierte Mail mit PDF (S/MIME)",
      { type: "multipart/signed", childNodes: [mixed(text, { type: "application/pdf" }), { type: "application/pkcs7-signature", disposition: "attachment" }] },
      true,
    ],
    ["Lesebestätigung", { type: "multipart/report", childNodes: [text, { type: "message/disposition-notification" }] }, false],
    ["Kalendereintrag", mixed(alternative, { type: "text/calendar", parameters: { name: "termin.ics" } }), false],
    ["Zustellbericht", { type: "multipart/report", childNodes: [text, { type: "message/delivery-status" }] }, false],
    ["leerer multipart-Teil", { type: "multipart/mixed" }, false],
    ["PDF als Anhang", mixed(alternative, { type: "application/pdf", disposition: "attachment" }), true],
    ["PDF ohne Content-Disposition", mixed(text, { type: "application/pdf" }), true],
    ["PDF inline", mixed(text, { type: "application/pdf", disposition: "inline" }), true],
    [
      "PDF mit Content-ID in multipart/mixed",
      mixed(alternative, { type: "application/pdf", disposition: "attachment", id: "<rechnung@lieferant.example>" }),
      true,
    ],
    ["PDF in multipart/related, ohne Content-ID", { type: "multipart/related", childNodes: [html, { type: "application/pdf" }] }, true],
    ["Foto als Anhang", mixed(text, { type: "image/jpeg", disposition: "attachment" }), true],
    ["Foto ohne Content-Disposition", mixed(text, { type: "image/jpeg", parameters: { name: "beleg.jpg" } }), true],
    [
      "Bild mit Content-ID in multipart/related, ohne Disposition",
      { type: "multipart/related", childNodes: [html, { type: "image/gif", id: "<bild@absender.example>" }] },
      false,
    ],
    ["HEIC vom Handy", mixed(text, { type: "image/heic", disposition: "attachment" }), true],
    ["E-Rechnung als XML", mixed(text, { type: "application/xml", disposition: "attachment" }), true],
    ["Typ unbekannt (octet-stream)", mixed(text, { type: "application/octet-stream", parameters: { name: "Rechnung" } }), true],
    ["falscher Typ, aber Dateiname .pdf", mixed(text, { type: "application/x-download", dispositionParameters: { filename: "Rechnung-0815.PDF" } }), true],
    [
      "PDF als application/download ohne Dateiendung",
      mixed(text, { type: "application/download", disposition: "attachment", dispositionParameters: { filename: "Rechnung_4711" } }),
      true,
    ],
    ["Outlook-Anhang winmail.dat: kann eine Rechnung enthalten", mixed(text, { type: "application/ms-tnef", parameters: { name: "winmail.dat" } }), true],
    ["weitergeleitete Mail mit PDF", mixed(text, { type: "message/rfc822", childNodes: [mixed(text, { type: "application/pdf" })] }), true],
    ["weitergeleitete Mail ohne Anhang", mixed(text, { type: "message/rfc822", childNodes: [alternative] }), false],
    ["weitergeleitete Mail ohne Struktur", mixed(text, { type: "message/rfc822" }), true],
    ["keine Struktur vom Server", undefined, true],
  ])("%s", (_name, structure, expected) => {
    expect(mayCarryReceipt(structure)).toBe(expected);
  });
});

describe("envelopes: Absender und Struktur blockweise", () => {
  beforeEach(() => {
    state.capabilities = new Map();
    state.calls = [];
    state.gone = new Set();
    state.broken = new Set();
    state.extra = [];
  });

  const read = async (uids: number[], transport: "imap" | "instance" = "imap") => {
    const connection = await imapConnect({ ...settings("seen"), transport }, "pw", "Belege");
    const heads = [];
    for await (const head of connection.envelopes(uids)) heads.push(head);
    return heads;
  };

  it("fragt je 200 Mails einmal nach Umschlag und Struktur, ohne eine Mail zu laden", async () => {
    state.head = () => ({
      envelope: { from: [{ address: "rechnung@lieferant.example" }], messageId: "<mai@lieferant.example>" },
      bodyStructure: { type: "multipart/mixed", childNodes: [{ type: "text/plain" }, { type: "application/pdf", disposition: "attachment" }] },
    });
    const heads = await read(Array.from({ length: 450 }, (_, i) => i + 1));
    expect(heads).toHaveLength(450);
    expect(heads[449]).toEqual({ uid: 450, sender: "rechnung@lieferant.example", receiptAttachment: true, messageId: "<mai@lieferant.example>" });
    expect(state.calls.filter((call) => call.startsWith("fetchAll"))).toEqual([
      "fetchAll 1-200 envelope,bodyStructure uid",
      "fetchAll 201-400 envelope,bodyStructure uid",
      "fetchAll 401-450 envelope,bodyStructure uid",
    ]);
  });

  it("nimmt nur angefragte Mails, je eine, auch wenn der Server ungefragte oder verteilte FETCH-Zeilen schickt", async () => {
    const seen = { flags: new Set(["\\Seen"]) };
    // Mail 1 kommt in zwei Zeilen: Umschlag, dann Struktur
    state.head = (uid) => ({
      envelope: { from: [{ address: "info@shop.example" }] },
      ...(uid === 1 ? {} : { bodyStructure: { type: "text/plain" } }),
    });
    state.extra = [
      { uid: 1, bodyStructure: { type: "multipart/mixed", childNodes: [{ type: "text/plain" }, { type: "application/pdf" }] } },
      { uid: 1, ...seen },
      { uid: 8000, ...seen },
    ];
    expect(await read([1, 2])).toEqual([
      { uid: 1, sender: "info@shop.example", receiptAttachment: true },
      { uid: 2, sender: "info@shop.example", receiptAttachment: false },
    ]);
  });

  it("führt die Zeilen einer Mail zusammen: die Struktur aus der zweiten Zeile zählt", async () => {
    // Mail 1 kommt in zwei Zeilen: Umschlag, dann Struktur ohne möglichen Beleg
    state.head = (uid) => ({
      envelope: { from: [{ address: "info@shop.example" }] },
      ...(uid === 1 ? {} : { bodyStructure: { type: "text/plain" } }),
    });
    state.extra = [
      { uid: 1, bodyStructure: { type: "multipart/mixed", childNodes: [{ type: "text/plain" }, { type: "application/zip", disposition: "attachment" }] } },
    ];
    expect(await read([1, 2])).toEqual([
      { uid: 1, sender: "info@shop.example", receiptAttachment: false },
      { uid: 2, sender: "info@shop.example", receiptAttachment: false },
    ]);
  });

  it("fragt nach einem gescheiterten Block jede Mail einzeln; eine Mail ohne lesbare Struktur gilt als möglicher Beleg", async () => {
    state.broken = new Set([2]);
    state.gone = new Set([3]);
    state.head = () => ({ envelope: { from: [{ address: "info@shop.example" }] }, bodyStructure: { type: "text/plain" } });
    expect(await read([1, 2, 3, 4])).toEqual([
      { uid: 1, sender: "info@shop.example", receiptAttachment: false },
      { uid: 2, sender: "info@shop.example", receiptAttachment: true },
      { uid: 4, sender: "info@shop.example", receiptAttachment: false },
    ]);
    expect(state.calls.filter((call) => call.startsWith("fetch"))).toEqual([
      "fetchAll 1-4 envelope,bodyStructure uid",
      "fetchOne 1 envelope,bodyStructure",
      "fetchOne 2 envelope,bodyStructure",
      "fetchOne 2 envelope",
      "fetchOne 3 envelope,bodyStructure",
      "fetchOne 4 envelope,bodyStructure",
    ]);
  });

  it.each([
    ["instance", "SERVERBUG"],
    ["imap", expect.objectContaining({ responseText: "Antwort des Servers" })],
  ] as const)("schreibt mit dem Zugang „%s“ zur unlesbaren Struktur die passende Ursache ins Log (#2758)", async (transport, cause) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    state.broken = new Set([2]);
    await read([2], transport);
    expect(warn.mock.calls).toEqual([
      ["Postfach für Belege: Struktur im Block nicht lesbar, jede Mail einzeln", cause],
      ["Postfach für Belege: Struktur von Mail 2 nicht lesbar, sie wird geladen", cause],
    ]);
    warn.mockRestore();
  });

  it("lässt Mails aus, die es nicht mehr gibt, und lädt eine Mail ohne Struktur im Zweifel", async () => {
    state.gone = new Set([2]);
    state.head = (uid) => (uid === 3 ? {} : { envelope: { from: [{ address: "info@shop.example" }] }, bodyStructure: { type: "text/plain" } });
    expect(await read([1, 2, 3])).toEqual([
      { uid: 1, sender: "info@shop.example", receiptAttachment: false },
      { uid: 3, sender: "", receiptAttachment: true },
    ]);
  });
});
