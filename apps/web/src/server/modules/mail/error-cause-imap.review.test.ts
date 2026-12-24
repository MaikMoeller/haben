import { once } from "node:events";
import { createServer, type Server } from "node:net";
import { createInterface } from "node:readline";
import { ImapFlow } from "imapflow";
import { afterEach, describe, expect, it } from "vitest";
import { errorCause } from "./error-cause.ts";

/** RFC 9051, 7.1: Der Code in eckigen Klammern hinter NO ist freiwillig. Dieser Server nennt keinen. */
function imapServer(loginOk: boolean) {
  return createServer((socket) => {
    socket.on("error", () => {});
    socket.write("* OK bereit\r\n");
    createInterface({ input: socket }).on("line", (line) => {
      const [tag, command] = line.split(" ");
      const name = command?.toUpperCase();
      if (name === "CAPABILITY") socket.write(`* CAPABILITY IMAP4rev1\r\n${tag} OK fertig\r\n`);
      else if (name === "LOGIN") socket.write(loginOk ? `${tag} OK angemeldet\r\n` : `${tag} NO LOGIN failed.\r\n`);
      else if (name === "SELECT") socket.write(`${tag} NO Mailbox does not exist\r\n`);
      else if (name === "LOGOUT") socket.end(`* BYE\r\n${tag} OK\r\n`);
      else socket.write(`${tag} OK fertig\r\n`);
    });
  });
}

let server: Server | null = null;
async function fehler(loginOk: boolean): Promise<unknown> {
  server = imapServer(loginOk).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("kein Port");
  const client = new ImapFlow({
    host: "127.0.0.1",
    port: address.port,
    secure: false,
    doSTARTTLS: false,
    auth: { user: "belege@firma.example", pass: "geheim-2758" },
    logger: false,
  });
  client.on("error", () => {});
  try {
    await client.connect();
    await client.getMailboxLock("Belege");
  } catch (error) {
    return error;
  } finally {
    client.close();
  }
  throw new Error("Der Server hätte ablehnen müssen.");
}

describe("Ursache eines IMAP-Fehlers ohne Antwortcode (#2758)", () => {
  afterEach(() => void server?.close());

  it("nennt eine abgelehnte Anmeldung", async () => {
    const error = await fehler(false);
    expect(error).toMatchObject({ authenticationFailed: true });
    expect(errorCause(error)).toBe("Anmeldung abgelehnt");
  });

  it("nennt einen Ordner, den es nicht gibt", async () => {
    const error = await fehler(true);
    expect(errorCause(error)).toBe("Ordner nicht gefunden");
  });
});
