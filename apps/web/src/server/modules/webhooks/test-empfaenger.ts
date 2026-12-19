import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/*
 * Nachgebauter Empfänger für die Tests der Webhooks: merkt sich Kopfzeilen und Body als Text (die Signatur gilt für die
 * Bytes, nicht für das geparste JSON) und antwortet mit dem Status, den der Test vorgibt.
 */

export interface Empfangen {
  headers: IncomingHttpHeaders;
  body: string;
}

export interface Empfaenger {
  url: string;
  received: Empfangen[];
  /** Status der nächsten Antworten der Reihe nach; ist die Liste leer, gilt `status` */
  queue: number[];
  status: number;
  /** Läuft vor jeder Antwort, etwa um eine langsame Gegenstelle nachzubilden oder mitten in der Zustellung etwas zu ändern */
  beimEmpfang?: () => Promise<void>;
  close(): Promise<void>;
}

export async function empfaengerStarten(status = 200): Promise<Empfaenger> {
  const state: Omit<Empfaenger, "url" | "close"> = { received: [], queue: [], status };
  const server: Server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      state.received.push({ headers: request.headers, body: Buffer.concat(chunks).toString("utf8") });
      await state.beimEmpfang?.();
      response.writeHead(state.queue.shift() ?? state.status, { "content-type": "text/plain" });
      response.end("ok");
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return Object.assign(state, {
    url: `http://127.0.0.1:${port}/webhook`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  });
}
