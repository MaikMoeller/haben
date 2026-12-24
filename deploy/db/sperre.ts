import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { buffer } from "node:stream/consumers";
import { createServer } from "node:https";
import { MAX_PLAETZE_BYTES, oeffnen, pruefeVolume } from "./volume.ts";

const token = readFileSync("/run/haben-db/token", "utf8").trim();
if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("Als Token 32 zufällige Bytes in Hex angeben.");
const erwartet = Buffer.from(`Bearer ${token}`);
const volume = pruefeVolume(process.argv[2]!);

function antwort(res: ServerResponse, status: number, body?: Buffer) {
  res.writeHead(status, { "Cache-Control": "no-store", Connection: "close", "Content-Type": "application/octet-stream" });
  res.end(body);
}

async function anfrage(req: IncomingMessage, res: ServerResponse) {
  if (req.method === "GET" && req.url === "/bereit") return antwort(res, 200);
  const auth = Buffer.from(req.headers.authorization ?? "");
  if (auth.length !== erwartet.length || !timingSafeEqual(auth, erwartet)) return antwort(res, 403);
  if (req.method === "GET" && req.url === "/plaetze") {
    return volume.neu ? antwort(res, 404) : antwort(res, 200, readFileSync(volume.plaetze));
  }
  if (req.method !== "POST" || req.url !== (volume.neu ? "/initialisieren" : "/entsperren")) return antwort(res, 409);
  // 32 Byte Datenbankschlüssel, nur beim ersten Aufruf gefolgt von den bereits verpackten Schlüsselplätzen.
  const size = Number(req.headers["content-length"]);
  if (!Number.isSafeInteger(size) || (volume.neu ? size <= 32 || size > 32 + MAX_PLAETZE_BYTES : size !== 32)) return antwort(res, 400);
  if (req.headers["transfer-encoding"]) return antwort(res, 400);
  const body = await buffer(req);
  try {
    if (body.length !== size) return antwort(res, 400);
    if (!server.listening) return antwort(res, 409);
    if (!oeffnen(volume, body.subarray(0, 32), body.subarray(32))) return antwort(res, 403);
    antwort(res, 204);
    server.close();
    setTimeout(() => process.exit(0), 500).unref();
  } finally {
    body.fill(0);
  }
}

const server = createServer(
  {
    key: readFileSync("/run/haben-db/tls.key"),
    cert: readFileSync("/run/haben-db/tls.crt"),
    minVersion: "TLSv1.3",
    maxHeaderSize: 2048,
    requestTimeout: 10000,
  },
  (req, res) => {
    void anfrage(req, res).catch(() => {
      if (req.aborted) return;
      console.error("haben-db: Entsperren fehlgeschlagen. Volume, Geräterecht und Dateisystem prüfen.");
      process.exit(1);
    });
  },
);
server.maxConnections = 16;
server.setTimeout(15000);
server.listen(5433, "0.0.0.0", () => console.info("haben-db: wartet auf den Datenbankschlüssel."));
