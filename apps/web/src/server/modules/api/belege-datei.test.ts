import { readFileSync, writeFileSync } from "node:fs";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { removeFile, sha256Of, sniff } from "../../storage.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

/* Originaldatei eines Belegs über die REST-API (#3872) */

const bytesOf = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));
/** Kleinste Dateien, die Haben am Inhalt erkennt, mit Bytes, die kein gültiges UTF-8 sind */
const DATEIEN = {
  "application/pdf": bytesOf("%PDF-1.4\n% \xe2\xfc\n%%EOF\n"),
  "image/jpeg": bytesOf("\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01"),
  "image/png": bytesOf("\x89PNG\r\n\x1a\n\x00\xff"),
  "image/webp": bytesOf("RIFF\x04\x00\x00\x00WEBP\xff"),
  "image/heic": bytesOf("\x00\x00\x00\x18ftypheic\xff"),
  // ü als 0xFC: Ein charset=utf-8 in der Antwort wäre hier falsch
  "application/xml": bytesOf('<?xml version="1.0" encoding="ISO-8859-1"?>\r\n<Rechnung>M\xfcller</Rechnung>\r\n'),
} as const;
const PDF = DATEIEN["application/pdf"];
const XRECHNUNG = new Uint8Array(
  readFileSync(new URL("../../../../../../packages/dokumente/test-fixtures/e-rechnung/abschlag-xrechnung-ubl.xml", import.meta.url)),
);
const UNBEKANNT = "00000000-0000-4000-8000-000000000000";

describe.skipIf(!testDatabaseUrl)("REST-API GET /belege/{id}/datei (Postgres, #3872)", () => {
  type Scope = import("../mcp/index.ts").TokenScope;
  let api: typeof import("./index.ts");
  let apiDocuments: typeof import("./documents.ts");
  let mcp: typeof import("../mcp/index.ts");
  let mcpServer: typeof import("../mcp/server.ts");
  let belege: typeof import("../belege/index.ts");
  let env: typeof import("../../env.ts").env;
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber') on conflict do nothing`;
    api = await import("./index.ts");
    apiDocuments = await import("./documents.ts");
    mcp = await import("../mcp/index.ts");
    mcpServer = await import("../mcp/server.ts");
    belege = await import("../belege/index.ts");
    ({ env } = await import("../../env.ts"));
  }, 30_000);

  afterAll(async () => {
    await apiDocuments?.drainDocumentBackgroundForTests();
    await sql?.end();
  });

  beforeEach(async () => {
    await apiDocuments.drainDocumentBackgroundForTests();
    mcpServer.resetRateLimitForTests();
    await leeren(sql)`truncate mcp_calls, mcp_tokens, journal_lines, journal_entries, document_amounts, documents, company cascade`;
    await sql`insert into company (id, name, kontenrahmen) values (1, 'Testfirma', 'SKR03')`;
    await mcp.setMcpEnabled(actor, true);
  });

  const token = async (scopes: Scope[], finalizeSource?: string) =>
    (await mcp.createMcpToken({ name: "Monatspaket", days: 30, scopes, ...(finalizeSource ? { finalizeSource } : {}) }, new Date(), actor)).token;

  const send = (tokenValue: string | null, path: string, init: RequestInit = {}) =>
    api.handleApiRequest(new Request(`http://localhost:3000/api/v1${path}`, { ...init, headers: tokenValue ? { Authorization: `Bearer ${tokenValue}` } : {} }));
  const datei = (tokenValue: string | null, id: string) => send(tokenValue, `/belege/${id}/datei`);

  const beleg = async (bytes: Uint8Array = PDF, filename = "rechnung.pdf") => (await belege.uploadDocument(actor, { bytes, filename })).id;

  async function erwarteDatei(response: Response, bytes: Uint8Array, mimeType = "application/pdf") {
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(mimeType);
    expect(response.headers.get("content-disposition")).toMatch(/^attachment; /);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(Buffer.from(await response.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
  }

  it.each([...Object.entries(DATEIEN), ["application/xml", XRECHNUNG] as const])(
    "liefert %s Byte für Byte, wie es über die API hochgeladen wurde, und nennt seinen SHA-256",
    async (mimeType, bytes) => {
      expect(sniff(bytes)?.mimeType).toBe(mimeType);
      const form = new FormData();
      form.append("datei", new File([bytes], "beleg"));
      const angelegt = await send(await token(["belege:anlegen"]), "/belege", { method: "POST", body: form });
      expect(angelegt.status).toBe(201);
      const { id, sha256 } = (await angelegt.json()) as { id: string; sha256: string };
      expect(sha256).toBe(sha256Of(bytes));

      const t = await token(["belege:dateien"]);
      await erwarteDatei(await datei(t, id), bytes, mimeType);
      expect(await (await send(t, `/belege/${id}`)).json()).toMatchObject({ id, sha256 });
      expect(await (await send(t, "/belege")).json()).toMatchObject({ data: [{ id, sha256 }] });
    },
  );

  it("nennt den Dateinamen des Belegs, auch mit Umlaut, Anführungszeichen und Klammern", async () => {
    const id = await beleg(PDF, 'Rechnung "Müller" (1).pdf');
    const response = await datei(await token(["belege:dateien"]), id);
    expect(response.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''Rechnung%20%22M%C3%BCller%22%20%281%29.pdf");
  });

  it("nimmt den Typ aus dem Inhalt, nicht aus dem gespeicherten Wert, der im Altbestand vom alten Programm stammt", async () => {
    const t = await token(["belege:dateien"]);
    const id = await beleg();
    await sql`update documents set mime_type = 'text/html' where id = ${id}`;
    await erwarteDatei(await datei(t, id), PDF);

    const { storeFile } = await import("../../storage.ts");
    const fremd = bytesOf("PK\x03\x04 kein Belegformat");
    const sha256 = await storeFile(fremd);
    await sql`update documents set sha256 = ${sha256} where id = ${id}`;
    await erwarteDatei(await datei(t, id), fremd, "application/octet-stream");
  });

  it("verlangt belege:dateien: Kein anderes Recht gibt die Datei heraus, und das neue lädt nichts hoch", async () => {
    const id = await beleg();
    expect((await datei(null, id)).status).toBe(401);
    for (const scope of mcp.TOKEN_SCOPES) {
      mcpServer.resetRateLimitForTests();
      const quelle = (mcp.QUELLEN_RECHTE as readonly Scope[]).includes(scope);
      if (quelle) continue;
      const t = await token([scope]);
      expect((await datei(t, id)).status, scope).toBe(scope === "belege:dateien" ? 200 : 403);
    }
    // Die Rechte einer Quelle brauchen beim Anlegen eine vorhandene Quelle; hier genügt die Prüfung selbst
    for (const scope of mcp.QUELLEN_RECHTE) expect(mcp.hasScope([scope], "belege:dateien"), scope).toBe(false);

    const lesen = await token(["belege:lesen"]);
    const verboten = await datei(lesen, id);
    expect(((await verboten.json()) as { error: { message: string } }).error.message).toContain("belege:dateien");
    // Ohne das Recht verrät die Antwort nicht, ob es den Beleg gibt
    expect((await datei(lesen, UNBEKANNT)).status).toBe(403);

    const form = new FormData();
    form.append("datei", new File([DATEIEN["image/png"]], "beleg.png"));
    expect((await send(await token(["belege:dateien"]), "/belege", { method: "POST", body: form })).status).toBe(403);
  });

  it("antwortet für einen unbekannten Beleg mit 404", async () => {
    const t = await token(["belege:dateien"]);
    const response = await datei(t, UNBEKANNT);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "not_found", message: "Beleg nicht gefunden." } });
    expect((await datei(t, "keine-uuid")).status).toBe(404);
  });

  it("liefert gebuchte, stornierte und abgelegte Belege genauso", async () => {
    const t = await token(["belege:dateien"]);
    const id = await beleg();
    await belege.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Tankstelle Nord",
        supplierUstId: "",
        invoiceNumber: "T-1",
        documentDate: "2026-09-15",
        dueDate: null,
        category: "fahrtkosten",
        payment: "bank",
        note: "",
        amounts: [{ taxRate: 1900, net: 5000, tax: 950 }],
      }),
    );
    await belege.bookDocument(actor, id);
    await erwarteDatei(await datei(t, id), PDF);
    await belege.cancelDocument(actor, id, { reason: "Falsch erfasst", allocationIds: [] }, "2026-10-01");
    expect(await (await send(t, `/belege/${id}`)).json()).toMatchObject({ status: "gebucht", cancelledOn: expect.any(String) });
    await erwarteDatei(await datei(t, id), PDF);

    const abgelegt = await beleg(DATEIEN["image/jpeg"], "vertrag.jpg");
    await belege.ablegenDocument(actor, abgelegt, "Vertrag");
    await erwarteDatei(await datei(t, abgelegt), DATEIEN["image/jpeg"], "image/jpeg");
  });

  it("ändert am Beleg nichts, auch nicht an einer unterbrochenen Auslesung, und geht im Nur-Lese-Modus", async () => {
    const t = await token(["belege:dateien"]);
    const id = await beleg();
    await sql`update documents set extraction_status = 'laeuft', extraction_queue_position = null where id = ${id}`;
    const stand = async () => ({
      beleg: await sql`select * from documents where id = ${id}`,
      protokoll: await sql`select count(*)::int as n from audit_log`,
    });
    const vorher = await stand();
    await erwarteDatei(await datei(t, id), PDF);
    const config = env();
    const readonly = config.HABEN_READONLY;
    config.HABEN_READONLY = true;
    try {
      await erwarteDatei(await datei(t, id), PDF);
    } finally {
      config.HABEN_READONLY = readonly;
    }
    expect(await stand()).toEqual(vorher);
    expect(vorher.beleg[0]!.extraction_status).toBe("laeuft");
  });

  it.each(["fehlt", "beschädigt"])("meldet eine Datei, die im Speicher %s, als internen Fehler ohne Pfad und Hash", async (fall) => {
    const id = await beleg();
    const sha256 = sha256Of(PDF);
    if (fall === "fehlt") await removeFile(sha256);
    else {
      const { currentStorage } = await import("../../storage.ts");
      writeFileSync(currentStorage().speicher.pfad(sha256), "etwas anderes");
    }
    try {
      const response = await datei(await token(["belege:dateien"]), id);
      expect(response.status).toBe(500);
      const text = await response.text();
      expect(JSON.parse(text)).toMatchObject({ error: { code: "internal_error" } });
      expect(text).not.toContain(sha256);
      expect(text).not.toContain(env().DOCUMENTS_DIR);
    } finally {
      await removeFile(sha256);
    }
  });
});
