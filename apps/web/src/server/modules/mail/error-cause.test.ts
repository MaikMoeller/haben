import { describe, expect, it, vi } from "vitest";
import { errorCause, logFailure } from "./error-cause.ts";
import { MailError } from "./errors.ts";

const password = "geheim-2758";
const fehler = (message: string, felder: object = {}) => Object.assign(new Error(message), felder);

/** Felder wie nodemailer 10.5 und imapflow 2.11 sie gegen lokale Testserver liefern */
describe("Ursache eines Mailfehlers für das Server-Log", () => {
  it.each([
    [
      "falsches SMTP-Passwort",
      fehler(`Invalid login: 535 ${password}`, { code: "EAUTH", response: `535 ${password}`, responseCode: 535, command: "AUTH PLAIN" }),
      "EAUTH, 535, AUTH PLAIN",
    ],
    [
      "nicht vertrauenswürdiges Zertifikat",
      fehler("self signed certificate", { code: "ESOCKET", originalCode: "DEPTH_ZERO_SELF_SIGNED_CERT", command: "CONN" }),
      "ESOCKET, DEPTH_ZERO_SELF_SIGNED_CERT, CONN",
    ],
    [
      "Kennungen mit Ziffern",
      fehler("x", { code: "ESOCKET", originalCode: "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION", command: "AUTH CRAM-MD5" }),
      "ESOCKET, ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION, AUTH CRAM-MD5",
    ],
    [
      "falsches IMAP-Passwort",
      fehler("Command failed", {
        responseText: password,
        executedCommand: `2 LOGIN "nutzer" "${password}"`,
        serverResponseCode: "AUTHENTICATIONFAILED",
        authenticationFailed: true,
      }),
      "Anmeldung abgelehnt, AUTHENTICATIONFAILED",
    ],
    ["Datenbankfehler hinter der Hülle von Drizzle", new Error(`insert … ${password}`, { cause: fehler("doppelt", { code: "23505" }) }), "23505"],
    ["eigene Meldung", new MailError("Der SMTP-Zugang ist unvollständig."), "Der SMTP-Zugang ist unvollständig."],
    ["Fehler ohne Kennung", new TypeError(password), "ohne Kennung (TypeError)"],
    ["kein Fehlerobjekt", password, "ohne Kennung"],
    [
      "Serverantwort an der Stelle einer Kennung",
      fehler("x", { code: `535 ${password}\nzweite Zeile`, responseCode: password, command: `AUTH ${password}`, serverResponseCode: password }),
      "ohne Kennung (Error)",
    ],
  ])("%s", (_, error, erwartet) => {
    expect(errorCause(error)).toBe(erwartet);
  });
});

it("schreibt je Fehler genau eine Zeile ohne Steuerzeichen ins Server-Log", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    logFailure("Versand", "a\nb\u001bc\u0085d\u009be\u2028f\u2029g\u202eh – Büro „Süd“");
    expect(log.mock.calls).toEqual([["Versand: a b c d e f g h – Büro „Süd“"]]);
  } finally {
    log.mockRestore();
  }
});
