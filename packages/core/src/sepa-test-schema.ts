import { createHash } from "node:crypto";

const VERSUCHE = 3;
const ZEITLIMIT_MS = 7_000;
// Nach einem 429 braucht GitHub Sekunden; mit drei Zeitlimits bleibt es unter den 30 s der Tests
const PAUSEN_MS = [2_000, 5_000] as const;
const VERSUCHSNUMMERN = Array.from({ length: VERSUCHE }, (_, versuch) => versuch);

type Warte = (ms: number) => Promise<void>;
type SchemaFetch = (url: string, init?: RequestInit) => Promise<Response>;

const warten: Warte = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Lädt ein externes Testschema begrenzt oft und nimmt nur den festgeschriebenen Inhalt an. */
export async function loadVerifiedSchema(url: string, sha256: string, fetcher: SchemaFetch = fetch, pause: Warte = warten): Promise<string | null> {
  for (const versuch of VERSUCHSNUMMERN) {
    try {
      const response = await fetcher(url, { signal: AbortSignal.timeout(ZEITLIMIT_MS) });
      if (!response.ok) {
        if (response.status !== 429 && response.status < 500) return null;
        if (versuch === VERSUCHE - 1) return null;
        await pause(PAUSEN_MS[versuch]!);
        continue;
      }

      const bytes = new Uint8Array(await response.arrayBuffer());
      const gepruefterHash = createHash("sha256").update(bytes).digest("hex");
      if (gepruefterHash !== sha256) return null;
      return new TextDecoder().decode(bytes);
    } catch {
      if (versuch === VERSUCHE - 1) return null;
      await pause(PAUSEN_MS[versuch]!);
    }
  }
  return null;
}
