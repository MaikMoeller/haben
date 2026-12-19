import { createHmac, randomBytes } from "node:crypto";

/*
 * Signatur der Webhooks nach Standard Webhooks, symmetrisch (v1):
 * https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md#signature-scheme
 */

const PRAEFIX = "whsec_";

/** Neues Secret: 32 zufällige Bytes, base64 mit whsec_ davor (die Spezifikation verlangt 24 bis 64 Bytes) */
export function neuesSecret(): string {
  return PRAEFIX + randomBytes(32).toString("base64");
}

/** Wert der Kopfzeile webhook-signature: HMAC-SHA256 über `id.zeitstempel.body` mit dem dekodierten Secret */
export function signatur(secret: string, id: string, zeitstempel: number, body: string): string {
  const schluessel = Buffer.from(secret.slice(PRAEFIX.length), "base64");
  return `v1,${createHmac("sha256", schluessel).update(`${id}.${zeitstempel}.${body}`).digest("base64")}`;
}
