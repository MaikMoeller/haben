import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";
import { serverEnvironment } from "./server-env.ts";

/** Ein zweiter, vom Test selbst gestarteter Server (beenden.spec.ts, langsame-anfrage.spec.ts, firmen-server.ts) */
export interface EigenerServer {
  prozess: ChildProcess;
  /** Was der Server bisher auf stdout geschrieben hat */
  stdout: () => string;
  /** stdout und stderr zusammen, in der Reihenfolge des Eintreffens */
  ausgabe: () => string;
}

/**
 * Startet `befehl` (der gebaute Server aus E2E_SERVER_COMMAND) auf `port` gegen `datenbank`, mit `umgebung` zusätzlich.
 * stdout und stderr werden gesammelt: Endet der Server zu früh, nennt `warteAufServer` den Grund, statt nur „nicht
 * erreichbar“ (#3429).
 */
export function starteEigenenServer(
  befehl: string,
  { port, datenbank, umgebung = {} }: { port: number; datenbank: string; umgebung?: NodeJS.ProcessEnv },
): EigenerServer {
  let stdout = "";
  let ausgabe = "";
  // exec: kill() trifft den Server selbst, nicht nur die Shell
  const prozess = spawn("sh", ["-c", `exec ${befehl}`], {
    stdio: ["ignore", "pipe", "pipe"],
    env: serverEnvironment({
      ...process.env,
      DATABASE_URL: datenbank,
      PORT: String(port),
      BETTER_AUTH_URL: `http://localhost:${port}`,
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? "e2e-geheimnis-mindestens-zweiunddreissig-zeichen",
      HABEN_ENCRYPTION_KEY: process.env.HABEN_ENCRYPTION_KEY ?? Buffer.alloc(32, 7).toString("base64"),
      HABEN_SCHEDULER: "off",
      HABEN_SETUP_CODE: "e2e-einrichtungscode",
      // Wie in Produktion herunterfahren: srvx schaltet sein Herunterfahren mit den close-Hooks ab, sobald CI oder TEST
      // gesetzt ist (gracefulShutdownPlugin), in GitHub Actions also immer. Leer statt gelöscht, damit better-auth
      // weiter eine CI erkennt.
      CI: "",
      TEST: "",
      ...umgebung,
    }),
  });
  prozess.stdout?.on("data", (teil: Buffer) => {
    stdout += teil.toString();
    ausgabe += teil.toString();
  });
  prozess.stderr?.on("data", (teil: Buffer) => {
    ausgabe += teil.toString();
  });
  return { prozess, stdout: () => stdout, ausgabe: () => ausgabe };
}

/** Ein Port, auf dem gerade niemand lauscht */
export async function freierPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const adresse = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (!adresse || typeof adresse === "string") throw new Error("kein Port");
  return adresse.port;
}

export function beendet(prozess: ChildProcess): boolean {
  return prozess.exitCode !== null || prozess.signalCode !== null;
}

function grund(server: EigenerServer): string {
  const { exitCode, signalCode } = server.prozess;
  const ende = signalCode ? `Signal ${signalCode}` : exitCode !== null ? `Exit-Code ${exitCode}` : "läuft noch";
  const letzte = server.ausgabe().trimEnd().split("\n").slice(-30).join("\n");
  return `${ende}; Ausgabe des Servers:\n${letzte || "(keine)"}`;
}

/** Wartet bis zu 30 s, bis `url` ohne Serverfehler antwortet; ist der Prozess vorher beendet, scheitert sie sofort mit dem Grund */
export async function warteAufServer(server: EigenerServer, url: string): Promise<void> {
  const ende = Date.now() + 30_000;
  while (Date.now() < ende) {
    if (beendet(server.prozess)) throw new Error(`Server für ${url} hat sich beendet, bevor er antwortete (${grund(server)})`);
    // Mit Zeitgrenze: Eine hängende Anfrage verbrauchte sonst die ganze Wartezeit
    const antwort = await fetch(url, { signal: AbortSignal.timeout(5_000) }).catch(() => undefined);
    if (antwort && antwort.status < 500) return;
    await new Promise((weiter) => setTimeout(weiter, 250));
  }
  throw new Error(`Server unter ${url} nach 30 s nicht erreichbar (${grund(server)})`);
}
