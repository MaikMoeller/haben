import { lookup } from "node:dns/promises";
import { inNetwork, parseIp, parseNetwork } from "@speicherstadt/auth-security/ip";

/*
 * Ziele der Webhooks (#3186): Link-Local (darunter die Metadaten der Cloud unter 169.254.169.254) und unbestimmte Adressen
 * (0.0.0.0 erreicht oft den eigenen Rechner) sind gesperrt, auch als IPv4-mapped IPv6 und hinter einem Namen. Das eigene
 * Netz und Loopback bleiben erlaubt: n8n läuft oft im selben Docker-Netz oder auf demselben Rechner.
 */

const GESPERRT = ["0.0.0.0/8", "169.254.0.0/16", "::/128", "fe80::/10"].map(parseNetwork);

export const gesperrt = (adresse: string) => {
  const ip = parseIp(adresse);
  return ip !== null && GESPERRT.some((netz) => inNetwork(ip, netz));
};

/** Hostname der URL ohne Klammern einer IPv6-Adresse */
export const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, "");

/**
 * Löst den Host auf und prüft jede Adresse; gesendet wird nur an die zurückgegebenen, damit ein Name zwischen Prüfung und
 * Senden nicht auf eine andere zeigen kann (DNS-Rebinding). Wirft, wenn der Name nicht auflöst.
 */
export async function zielAufloesen(host: string): Promise<{ adressen: string[] } | { gesperrt: string }> {
  const adressen = parseIp(host) ? [host] : (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);
  const verboten = adressen.find(gesperrt);
  return verboten ? { gesperrt: verboten } : { adressen };
}
