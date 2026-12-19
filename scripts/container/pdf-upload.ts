/** Nur in der leeren Wegwerf-Installation aus rollen-start.sh. Die App selbst verarbeitet die PDFs per HTTP. */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { setTimeout as warten } from "node:timers/promises";
import { textPdf } from "../../apps/web/src/server/modules/belege/test-text-pdf.ts";

const sql = new Bun.SQL(process.env.DATABASE_URL!);
const token = `hb_${randomBytes(32).toString("base64url")}`;
const TEXT = "Rechnung 4711 mit nicht eingebetteter Standardschrift Helvetica";
const api = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:3000/api/${path}`, { ...init, signal: AbortSignal.timeout(30_000) });

async function einrichten() {
  const anmeldung = await api("auth/sign-up/email", {
    method: "POST",
    headers: { origin: process.env.BETTER_AUTH_URL!, "content-type": "application/json", "x-haben-setup-code": process.env.HABEN_SETUP_CODE! },
    body: JSON.stringify({ name: "PDF-Test", email: "pdf@example.org", password: randomBytes(24).toString("hex") }),
  });
  assert.equal(anmeldung.status, 200, "Einrichtung");
  const cookie = anmeldung.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  assert.ok(cookie, "Sitzung fehlt");
  const { user } = (await anmeldung.json()) as { user: { id: string } };
  await sql`insert into company (id, name, kontenrahmen, mcp_enabled) values (1, 'PDF-Test', 'SKR03', true)
    on conflict (id) do update set mcp_enabled = true`;
  await sql`insert into mcp_tokens (name, created_by, responsible_id, token_hash, prefix, scopes, expires_at)
    values ('PDF-Test', ${user.id}, ${user.id}, ${createHash("sha256").update(token).digest("hex")}, 'hb_test', '{belege:anlegen}', now() + interval '10 minutes')`;
  return cookie;
}

async function hochladen(bytes: Uint8Array) {
  const body = new FormData();
  body.append("datei", new File([new Uint8Array(bytes)], "probe.pdf", { type: "application/pdf" }));
  const response = await api("v1/belege", { method: "POST", headers: { authorization: `Bearer ${token}` }, body });
  assert.equal(response.status, 201, "Belegupload");
  return ((await response.json()) as { id: string }).id;
}

async function bild(id: string, nr: number, cookie: string) {
  const response = await api(`belegseite/${id}/${nr}?breite=600`, { headers: { cookie } });
  assert.equal(response.status, 200, "Seitenbild");
  assert.match(response.headers.get("content-type") ?? "", /^image\/(png|jpeg)$/);
  return Buffer.from(await response.arrayBuffer());
}

try {
  const cookie = await einrichten();
  const defekt = await hochladen(Buffer.from("%PDF-1.4\nkaputt"));
  assert.equal((await api(`belegseite/${defekt}/1`, { headers: { cookie } })).status, 404);
  const id = await hochladen(textPdf([TEXT, ""]));
  const seite = await bild(id, 1, cookie);
  const leer = await bild(id, 2, cookie);
  assert.ok(seite.length > leer.length, "Helvetica fehlt im Seitenbild");
  // Der Upload startet die Auslesung für die Suche im Hintergrund.
  const ende = AbortSignal.timeout(30_000);
  while (true) {
    ende.throwIfAborted();
    const [row] = await sql`select text from file_texts where document_id = ${id}`;
    if (row) {
      assert.equal(row.text, TEXT);
      break;
    }
    await warten(200);
  }
  assert.equal((await api("health")).status, 200);
  console.log("PDF-Upload, defekte Datei, Seitenbild mit Helvetica und Suchtext geprüft");
} finally {
  await sql.close();
}
