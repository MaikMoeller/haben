/**
 * status: je Instanz laufende und eingetragene Version, Erreichbarkeit, ERiC, Speicher und letzte Sicherung. Version, ERiC, Speicher und Sicherung kommen aus der
 * App selbst (`haben status --json`, apps/web/src/server/modules/betrieb); das Werkzeug kennt weder ihre Pfade noch
 * ihre Tabellen.
 */
import { compose, type Ergebnis } from "./ausfuehren.ts";
import { instanzen } from "./instanzen.ts";
import type { Kontext } from "./kontext.ts";
import { tabelle } from "./liste.ts";
import { caddyImage } from "./proxy.ts";
import { bilder, eingetrageneVersion, nichtFest } from "./version.ts";
import { dienste, lauf } from "./zustand.ts";

interface AppStand {
  version: string;
  eric: string;
  sicherung: string;
  speicher: string;
}

/** Antwort von `haben status --json`; ein Image ohne den Befehl kennt docker nicht (Code 126/127) */
export function standAus(r: Ergebnis): AppStand {
  if (r.code !== 0) {
    const zuAlt = r.code === 126 || r.code === 127 || /executable file not found/.test(r.stderr);
    return { version: zuAlt ? "? (Image zu alt)" : "?", eric: "?", sicherung: "?", speicher: "?" };
  }
  try {
    const s = JSON.parse(r.stdout) as { version?: unknown; commit?: unknown; summary?: { eric?: unknown; backup?: unknown; speicher?: unknown } };
    const text = (w: unknown) => (typeof w === "string" && w !== "" ? w : "?");
    // Kurze Kennung des Commits (#887), damit sich etwa edge und das letzte Release unterscheiden; ältere Images ohne
    // das Feld zeigen nur die Version
    const commit = typeof s.commit === "string" && s.commit !== "" ? ` (${s.commit.slice(0, 7)})` : "";
    // Speicher seit #951; ältere Images ohne das Feld zeigen „?“
    return { version: `${text(s.version)}${commit}`, eric: text(s.summary?.eric), sicherung: text(s.summary?.backup), speicher: text(s.summary?.speicher) };
  } catch {
    return { version: "?", eric: "?", sicherung: "?", speicher: "?" };
  }
}

/**
 * Erreichbar, wenn /login über den Proxy antwortet: 200, oder eine Weiterleitung der App, die nicht verfolgt wird
 * (bis zur Einrichtung leitet /login nach /setup weiter, apps/web/src/routes/login.tsx)
 */
async function erreichbar(k: Kontext, domain: string): Promise<string> {
  const code = await k.abrufen(`https://${domain}/login`);
  return code !== null && code >= 200 && code < 400 ? "ja" : `nein (${String(code ?? 0).padStart(3, "0")})`;
}

/**
 * Die Version in den Dateien der Instanz, wie Compose sie liest (#3206); warnt auf der Fehlerausgabe vor jedem Image
 * ohne feste Version, denn ein `up -d` startet dann, was zuletzt geladen wurde
 */
async function eingetragen(k: Kontext, name: string, dir: string): Promise<string> {
  const liste = await bilder(k, dir);
  if (liste === null) return "?";
  const offen = nichtFest(liste);
  if (offen.length > 0)
    k.fehler(
      `${name}: nennt ${[...new Set(offen)].join(", ")} ohne feste Version; update trägt eine ein (docs/installation-instanzen.md, „Mit dem Werkzeug“).`,
    );
  return eingetrageneVersion(liste) ?? "?";
}

/** Stand aus der laufenden App, sonst der Zustand der Dienste */
async function standVon(k: Kontext, dir: string): Promise<AppStand> {
  switch (lauf(await dienste(k, dir), "app")) {
    case "laeuft":
      return standAus(await compose(k, dir, ["exec", "-T", "app", "haben", "status", "--json"]));
    case "fehler":
      return { version: "Fehler", eric: "–", sicherung: "? (Compose-Fehler)", speicher: "–" };
    case "neustart":
      return { version: "startet neu", eric: "–", sicherung: "–", speicher: "–" };
    case "gestoppt":
      return { version: "gestoppt", eric: "–", sicherung: "–", speicher: "–" };
  }
}

export async function status(k: Kontext): Promise<void> {
  const zeilen = [["Instanz", "Domain", "Version", "Eingetragen", "Erreichbar", "ERiC", "Speicher", "Letzte Sicherung"]];
  for (const { name, dir, env } of await instanzen(k.basis)) {
    const domain = env.get("DOMAIN") ?? "";
    const erreichbarText = await erreichbar(k, domain);
    const stand = await standVon(k, dir);
    zeilen.push([name, domain, stand.version, await eingetragen(k, name, dir), erreichbarText, stand.eric, stand.speicher, stand.sicherung]);
  }
  for (const zeile of tabelle(zeilen)) k.aus(zeile);
  const caddy = await caddyImage(k);
  if (caddy !== undefined && nichtFest([caddy]).length > 0)
    k.fehler(`Der gemeinsame Caddy nennt ${caddy} ohne feste Version; anheben mit: bun deploy/instanzen/haben-instanzen.ts update --caddy`);
}
