import { once } from "node:events";
import { createServer, type Server } from "node:net";
import { createInterface } from "node:readline";
import nodemailer from "nodemailer";
import { afterEach, describe, expect, it } from "vitest";
import { MailError, MailUnresolvedError } from "./errors.ts";
import { mayHaveArrived } from "./unresolved.ts";

/* Ob der Mailserver die Nachricht trotz eines Fehlers schon haben kann (#4062), gegen einen nachgebauten SMTP-Server */

type NachDerNachricht = "schweigt" | "trennt" | "lehnt ab";

let server: Server | undefined;

afterEach(() => void server?.close());

/** Nimmt die Nachricht an und antwortet dann wie angegeben; ohne Angabe meldet er sich gar nicht erst */
async function smtpServer(verhalten: NachDerNachricht | null): Promise<number> {
  server = createServer((socket) => {
    socket.on("error", () => {});
    if (verhalten === null) return;
    let nachricht = false;
    socket.write("220 localhost ESMTP\r\n");
    const zeilen = createInterface({ input: socket, crlfDelay: Infinity });
    // Bricht nodemailer die Verbindung ab, reicht readline den Fehler des Sockets weiter
    zeilen.on("error", () => {});
    zeilen.on("line", (line) => {
      if (nachricht) {
        if (line !== "." || verhalten === "schweigt") return;
        if (verhalten === "trennt") socket.destroy();
        else socket.write("554 Abgelehnt\r\n");
        return;
      }
      if (line === "DATA") {
        nachricht = true;
        socket.write("354 Los\r\n");
      } else socket.write("250 OK\r\n");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as { port: number }).port;
}

/** Die Begrüßung hat wie im Betrieb die kürzere Frist als eine Antwort (transport-smtp.ts) */
const fehlerVon = (port: number, tls: { ignoreTLS?: boolean; secure?: boolean } = { ignoreTLS: true }) =>
  nodemailer
    .createTransport({ host: "127.0.0.1", port, ...tls, socketTimeout: 1000, greetingTimeout: 200 })
    .sendMail({ from: "a@firma.example", to: "b@kunde.example", subject: "Rechnung", text: "Text" })
    .then(
      () => null,
      (error: unknown) => error,
    );

describe("Kann der Mailserver die Nachricht schon haben?", () => {
  it.each([
    ["schweigt", true],
    ["trennt", true],
    ["lehnt ab", false],
  ] as const)("Server %s nach der Nachricht: %s", async (verhalten, erwartet) => {
    const error = await fehlerVon(await smtpServer(verhalten));
    expect(error).toBeInstanceOf(Error);
    expect(mayHaveArrived(error)).toBe(erwartet);
  });

  it("ohne Verbindung oder Begrüßung ging sicher nichts hinaus", async () => {
    const port = await smtpServer(null);
    expect(mayHaveArrived(await fehlerVon(port))).toBe(false);
    server!.close();
    const frei = createServer().listen(0, "127.0.0.1");
    await once(frei, "listening");
    const { port: geschlossen } = frei.address() as { port: number };
    frei.close();
    await once(frei, "close");
    const error = await fehlerVon(geschlossen);
    expect(error).toBeInstanceOf(Error);
    expect(mayHaveArrived(error)).toBe(false);
  });

  it("scheitert der TLS-Aufbau, ging sicher nichts hinaus", async () => {
    const error = await fehlerVon(await smtpServer("schweigt"), { secure: true });
    expect(error).toMatchObject({ code: "ESOCKET" });
    expect(mayHaveArrived(error)).toBe(false);
    // Ein abgelaufenes Zertifikat meldet nodemailer ebenso
    expect(mayHaveArrived(Object.assign(new Error("certificate has expired"), { code: "ESOCKET", originalCode: "CERT_HAS_EXPIRED" }))).toBe(false);
    // Reißt die Verbindung später ab, steht der Systemaufruf dabei
    expect(mayHaveArrived(Object.assign(new Error("read ECONNRESET"), { code: "ESOCKET", syscall: "read" }))).toBe(true);
  });

  it("eigene Meldungen gelten als abgelehnt, außer der Versandweg weiß es selbst nicht", () => {
    expect(mayHaveArrived(new MailError("Der SMTP-Zugang ist unvollständig."))).toBe(false);
    expect(mayHaveArrived(new MailUnresolvedError("Keine Verbindung"))).toBe(true);
    expect(mayHaveArrived("kaputt")).toBe(false);
  });
});
