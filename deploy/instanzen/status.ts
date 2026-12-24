/**
 * Die App kennt Version, ERiC, Speicher und Sicherung. Ihre maschinenlesbaren Angaben bleiben bei --json erhalten,
 * die Tabelle für Menschen zeigt wie bisher die Kurzfassung.
 */
import { compose, type Ergebnis } from "./ausfuehren.ts";
import { type Instanz, instanzen } from "./instanzen.ts";
import { abbrechen, type Kontext } from "./kontext.ts";
import { eintrag, tabelle } from "./liste.ts";
import { caddyImage } from "./proxy.ts";
import { bilder, eingetrageneVersion, nichtFest } from "./version.ts";
import { dienste, lauf } from "./zustand.ts";

interface AppStand {
  version: string;
  eric: string;
  sicherung: string;
  speicher: string;
}

interface AppStatus {
  version: string;
  commit?: unknown;
  readonly?: unknown;
  summary?: { eric?: unknown; backup?: unknown; speicher?: unknown };
}

export function statusAus(r: Ergebnis): AppStatus | null {
  if (r.code !== 0) return null;
  try {
    const s = JSON.parse(r.stdout) as AppStatus | null;
    return s && typeof s.version === "string" && s.version !== "" ? s : null;
  } catch {
    return null;
  }
}

export function appStatus(k: Kontext, dir: string): Promise<Ergebnis> {
  return compose(k, dir, ["exec", "-T", "app", "haben", "status", "--json"]);
}

/** Ältere Images kennen einzelne Felder oder den ganzen Befehl noch nicht. */
export function standAus(r: Ergebnis, s = statusAus(r)): AppStand {
  if (!s) {
    const zuAlt = r.code === 126 || r.code === 127 || /executable file not found/.test(r.stderr);
    return { version: zuAlt ? "? (Image zu alt)" : "?", eric: "?", sicherung: "?", speicher: "?" };
  }
  const text = (w: unknown) => (typeof w === "string" && w !== "" ? w : "?");
  const commit = typeof s.commit === "string" && s.commit !== "" ? ` (${s.commit.slice(0, 7)})` : "";
  return { version: `${s.version}${commit}`, eric: text(s.summary?.eric), sicherung: text(s.summary?.backup), speicher: text(s.summary?.speicher) };
}

/** Warnt vor jedem Image ohne feste Version, denn ein up -d startet dann, was zuletzt geladen wurde. */
async function eingetragen(k: Kontext, name: string, dir: string): Promise<string | null> {
  const liste = await bilder(k, dir);
  if (liste === null) return null;
  const offen = nichtFest(liste);
  if (offen.length > 0)
    k.fehler(
      `${name}: nennt ${[...new Set(offen)].join(", ")} ohne feste Version; update trägt eine ein (docs/installation-instanzen.md, „Mit dem Werkzeug“).`,
    );
  return eingetrageneVersion(liste) ?? null;
}

const OHNE_APP = {
  fehler: { version: "Fehler", eric: "–", sicherung: "? (Compose-Fehler)", speicher: "–" },
  neustart: { version: "startet neu", eric: "–", sicherung: "–", speicher: "–" },
  gestoppt: { version: "gestoppt", eric: "–", sicherung: "–", speicher: "–" },
};

async function standVon(k: Kontext, i: Instanz) {
  const { name, domain } = eintrag(i);
  // Auch eine Weiterleitung von /login nach /setup zählt als erreichbar.
  const httpStatus = await k.abrufen(`https://${domain}/login`);
  const erreichbar = httpStatus !== null && httpStatus >= 200 && httpStatus < 400;
  const zustand = lauf(await dienste(k, i.dir), "app");
  const antwort = zustand === "laeuft" ? await appStatus(k, i.dir) : null;
  const app = antwort && statusAus(antwort);
  const version = await eingetragen(k, name, i.dir);
  const daten = { ...eintrag(i), zustand, eingetragen: version, erreichbar, httpStatus, app };
  const fehler = version === null || zustand === "fehler" || (zustand === "laeuft" && !app);
  const stand = zustand === "laeuft" ? standAus(antwort!, app) : OHNE_APP[zustand];
  const text = erreichbar ? "ja" : `nein (${String(httpStatus ?? 0).padStart(3, "0")})`;
  return { daten, fehler, zeile: [name, domain, stand.version, version ?? "?", text, stand.eric, stand.speicher, stand.sicherung] };
}

export async function status(k: Kontext): Promise<void> {
  const stand = [];
  for (const i of await instanzen(k.basis)) stand.push(await standVon(k, i));
  const caddy = await caddyImage(k);
  if (caddy !== undefined && nichtFest([caddy]).length > 0)
    k.fehler(`Der gemeinsame Caddy nennt ${caddy} ohne feste Version; anheben mit: bun deploy/instanzen/haben-instanzen.ts update --caddy`);
  if (k.json) {
    k.json({ instanzen: stand.map((s) => s.daten) });
    const fehler = stand.filter((s) => s.fehler).map((s) => s.daten.name);
    if (fehler.length) abbrechen(`Der Status ließ sich nicht vollständig abfragen: ${fehler.join(", ")}.`);
    return;
  }
  const titel = ["Instanz", "Domain", "Version", "Eingetragen", "Erreichbar", "ERiC", "Speicher", "Letzte Sicherung"];
  for (const zeile of tabelle([titel, ...stand.map((s) => s.zeile)])) k.aus(zeile);
}
