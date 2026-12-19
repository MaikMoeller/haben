import { lookup } from "node:dns/promises";
import { inNetwork, parseIp, parseNetwork, type Network } from "@speicherstadt/auth-security/ip";

/*
 * Adressen der KI-Auslesung aus den Einstellungen: Sie kommen vom Inhaber, laufen aber auf gehosteten Instanzen in
 * einem fremden Auftrag. Öffentliche Adressen sind erlaubt; lokale, private und Metadaten-Ziele nicht, auch nicht über
 * einen Hostnamen, der erst beim Abruf dorthin auflöst (dort prüft Haben erneut; ein DNS-Wechsel zwischen Prüfung und
 * fetch bleibt möglich). Lokales Ollama richtet der Betreiber weiter über
 * EXTRACTION_BASE_URL ein; dort prüft Haben nicht.
 */

const GESPERRTE_NETZE: Network[] = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "224.0.0.0/4",
  "240.0.0.0/4",
  "::/128",
  "::1/128",
  "fc00::/7",
  "fe80::/10",
  "ff00::/8",
].map(parseNetwork);

const GESPERRTE_NAMEN = new Set(["metadata.google.internal", "metadata.goog", "instance-data", "localhost"]);

function hostOf(url: URL): string {
  return url.hostname
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/\.+$/, "");
}

/** Nur die Adresse selbst, ohne DNS: lokale Namen, Metadaten-Hosts und private IP-Literale */
export function blockedHost(host: string): boolean {
  const name = host
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/\.+$/, "");
  if (name === "localhost" || name.endsWith(".localhost") || GESPERRTE_NAMEN.has(name)) return true;
  const ip = parseIp(name);
  return ip !== null && GESPERRTE_NETZE.some((netz) => inNetwork(ip, netz));
}

/** Was gegen die Adresse spricht; null heißt erlaubt. betterAuthUrl sperrt Haben selbst. */
export function endpointBlockedReason(url: URL, betterAuthUrl?: string): string | null {
  if (blockedHost(hostOf(url))) return "Die Adresse zeigt auf ein lokales oder internes Netz. Bitte eine öffentlich erreichbare Adresse eintragen.";
  if (betterAuthUrl) {
    try {
      if (new URL(betterAuthUrl).hostname.toLowerCase().replace(/\.+$/, "") === hostOf(url))
        return "Die Adresse zeigt auf Haben selbst. Bitte eine andere Adresse eintragen.";
    } catch {
      // ungültige BETTER_AUTH_URL: der Start prüft sie bereits
    }
  }
  return null;
}

/** Beim Abruf zusätzlich: löst der Host auf eine private Adresse (oder gar nicht) auf, gilt er als gesperrt */
export async function endpointAllowedAtFetch(endpoint: string, betterAuthUrl?: string): Promise<string | null> {
  const url = new URL(endpoint);
  const reason = endpointBlockedReason(url, betterAuthUrl);
  if (reason) return reason;
  const host = hostOf(url);
  if (parseIp(host)) return null;
  try {
    const addresses = await lookup(host, { all: true, verbatim: true });
    if (addresses.some((entry) => blockedHost(entry.address))) {
      return "Die Adresse löst auf ein lokales oder internes Netz auf. Bitte eine öffentlich erreichbare Adresse eintragen.";
    }
  } catch {
    // Fail-closed: ohne Auflösung kein Abruf an eine Adresse, deren Ziel unbekannt ist
    return "Die Adresse konnte nicht aufgelöst werden. Bitte eine öffentlich erreichbare Adresse eintragen.";
  }
  return null;
}
