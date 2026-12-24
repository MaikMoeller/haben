/**
 * Mehrere Instanzen von Haben nebeneinander: je Firma eine eigene Instanz mit eigener Datenbank, eigenen Belegen,
 * eigenen Schlüsseln und eigenem Backup, alle hinter einem gemeinsamen Caddy (docs/installation-instanzen.md, „Mehrere Instanzen“).
 * Läuft mit Bun direkt aus dem Checkout, ohne bun install: nur node:-Module und Bun.
 */
import { exklusiv } from "./betriebszustand.ts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { bunAusfuehren } from "./ausfuehren.ts";
import { standardeingabe } from "./eingabe.ts";
import { entfernen } from "./entfernen.ts";
import { firmen } from "./firmen.ts";
import { backupZeit } from "./backup-zeit.ts";
import { abbrechen, type Kontext } from "./kontext.ts";
import { liste } from "./liste.ts";
import { loeschen } from "./loeschen.ts";
import { neu } from "./neu.ts";
import { type PortalAngaben, portal } from "./portal.ts";
import type { NeuAngaben, SsoAngaben } from "./pruefen.ts";
import { sperren } from "./sperren.ts";
import { status } from "./status.ts";
import { type UpdateAngaben, update } from "./update.ts";
import { versionPruefen } from "./version.ts";
import { exportieren } from "./vollexport.ts";

export const HILFE = `Mehrere Instanzen von Haben nebeneinander, je Firma eine (docs/installation-instanzen.md, „Mehrere Instanzen“).

  bun deploy/instanzen/haben-instanzen.ts neu <name> <domain> [Optionen]   Instanz anlegen und starten
  bun deploy/instanzen/haben-instanzen.ts update [<name> …] [--neueste | --version x.y.z]
                     gewählte Instanzen (ohne Namen alle) nacheinander sichern, die Version fest eintragen, laden und starten, Stopp beim ersten
                     Fehler; ohne Schalter das neueste Release. Eine Version älter als eine laufende lehnt es ab
  bun deploy/instanzen/haben-instanzen.ts update --caddy
                     nur den gemeinsamen Caddy auf die feste Version dieses Checkouts anheben; alle Instanzen sind
                     dabei einige Sekunden nicht erreichbar
  bun deploy/instanzen/haben-instanzen.ts status [--json]  je Instanz Version, Erreichbarkeit, ERiC, Speicher und letzte Sicherung
  bun deploy/instanzen/haben-instanzen.ts liste [--json]   Name, Domain und Verzeichnis
                     --json für neu, status und liste: nur ein JSON-Objekt auf stdout, Meldungen auf stderr
  bun deploy/instanzen/haben-instanzen.ts firmen [<name> …]
                     Liste für „Firma wechseln“ (HABEN_FIRMEN) in alle bzw. die genannten Instanzen schreiben,
                     laufende Apps neu starten; vorher geprüft wie von der App, bei einem Fehler nichts geändert
  bun deploy/instanzen/haben-instanzen.ts sperren <name>       Nur-Lese-Modus einschalten
  bun deploy/instanzen/haben-instanzen.ts entsperren <name>    Schreiben wieder erlauben
  bun deploy/instanzen/haben-instanzen.ts export <name> <verzeichnis>
                     alle Jahresarchive schreiben und mit unzip prüfen, Ziel leer und außerhalb der Instanz
  bun deploy/instanzen/haben-instanzen.ts loeschen <name> --ja
                     nach sperren und geprüftem Export: Instanz samt Daten und Caddy-Eintrag löschen, Backup behalten
  bun deploy/instanzen/haben-instanzen.ts entfernen <name>
                     Proxy-Seite einer gelöschten Instanz wegnehmen: Eintrag in proxy/sites/, Netz des Caddy, ohne
                     ihn neu aufzubauen. Vorher selbst docker compose down -v und das Verzeichnis der Instanz
                     löschen; entfernen löscht keine Daten. Bei --eigener-proxy entfernt es nichts: Block und
                     Netz nimmst du aus deinem Proxy (siehe Meldung)
  bun deploy/instanzen/haben-instanzen.ts backup-zeit <name> HH:MM
                     Uhrzeit des täglichen Backups dieser Instanz ändern (BACKUP_TIME in der .env, Vorgabe 03:15) und
                     nur den Dienst backup neu starten; App und Datenbank laufen weiter
  bun deploy/instanzen/haben-instanzen.ts portal [<domain> --oidc-issuer URL --oidc-client-id ID --oidc-client-secret-…]
                     Firmenportal beim ersten Aufruf unter <basis>/firmenportal einrichten, danach mit den Instanzen
                     mit SSO abgleichen: Firmen, Farbe und Logo, HABEN_FIRMENPORTAL_URL; startet nur neu, was sich
                     geändert hat, und taugt so für cron

Ablage unter --basis bzw. $HABEN_INSTANZEN (Vorgabe ~/haben): je Instanz ein Verzeichnis mit compose.yml,
compose.override.yml und .env, dazu proxy/ mit dem gemeinsamen Caddy und einer Datei je Domain in proxy/sites/.
Braucht Bun, diesen Checkout und docker mit Compose 2.23 oder neuer.

Optionen für neu (--oidc-… ohne --sso auch für das erste portal):
  --neueste                  das neueste Release fest eintragen, auf einem Release-Tag des Checkouts dieses (Vorgabe)
  --version x.y.z            diese Version fest eintragen; neu und update laden sie vor dem Start
  --hersteller-id ID         ELSTER_HERSTELLER_ID setzen (sonst bleibt sie leer)
  --fints-produkt-id NR      FINTS_PRODUKT_ID setzen, eine eigene Registrierungsnummer für FinTS; ohne die Option blendet
                             die Instanz die Nummer im Image aus, FinTS bleibt aus (Registrierung bei der BaFin nötig)
  --firmenname NAME          Eintrag dieser Instanz in der Liste von firmen (HABEN_FIRMENNAME, Vorgabe: <name>)
  --betreiber-name NAME      HABEN_BETREIBER_NAME: „Betrieben von NAME“ in Navigation und Anmeldeseite
  --betreiber-support-url URL
  --betreiber-impressum-url URL
  --betreiber-datenschutz-url URL
                             HABEN_BETREIBER_SUPPORT_URL, _IMPRESSUM_URL, _DATENSCHUTZ_URL: Links dazu, nur
                             https://; jede Angabe wirkt für sich, ohne alle bleibt die Oberfläche wie sonst
  --backup-zeit HH:MM        BACKUP_TIME: Uhrzeit des täglichen Backups, etwa 02:40 (sonst 03:15); verteilt die Last, wenn
                             viele Instanzen auf einem Server laufen
  --eric-home PFAD           von Hand entpacktes ERiC einbinden, das sich alle Instanzen teilen können
  --eigener-proxy            keinen gemeinsamen Caddy starten; das Netz haben-proxy-<name> der Instanz anlegen und
                             den Block für den vorhandenen Proxy ausgeben
  --sso                      ausschließlich OpenID Connect, Gruppen haben-<name>-inhaber und -steuerberatung
  --oidc-issuer URL          mit --sso: Issuer des Anmeldedienstes
  --oidc-client-id ID        mit --sso: Client-ID dieser Instanz
  --oidc-client-secret-file PFAD
                             mit --sso: Datei mit dem ursprünglichen Clientsecret (kein Hash), nur für dich lesbar
  --oidc-client-secret-stdin mit --sso: Clientsecret von der Standardeingabe, etwa aus dem Passwortmanager; am
                             Terminal fragt das Werkzeug verdeckt danach
                             Als Argument gibt es das Secret nicht: Es stünde in der Prozessliste und in der
                             Shell-Historie.
  --oidc-name NAME           mit --sso: Anzeigename der Anmeldung (Vorgabe Authelia)
  --oidc-groups-claim NAME   einzelner Claim für die Gruppen bei neu --sso und beim ersten portal
                             (Vorgabe groups, für App-Rollen in Microsoft Entra ID roles)
  --nicht-starten            nur die Dateien anlegen, nichts starten`;

const OPTIONEN = {
  basis: { type: "string" },
  json: { type: "boolean" },
  ja: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  "hersteller-id": { type: "string" },
  "fints-produkt-id": { type: "string" },
  firmenname: { type: "string" },
  "betreiber-name": { type: "string" },
  "betreiber-support-url": { type: "string" },
  "betreiber-impressum-url": { type: "string" },
  "betreiber-datenschutz-url": { type: "string" },
  "backup-zeit": { type: "string" },
  "eric-home": { type: "string" },
  "eigener-proxy": { type: "boolean" },
  sso: { type: "boolean" },
  "oidc-issuer": { type: "string" },
  "oidc-client-id": { type: "string" },
  "oidc-client-secret-file": { type: "string" },
  "oidc-client-secret-stdin": { type: "boolean" },
  "oidc-name": { type: "string" },
  "oidc-groups-claim": { type: "string" },
  "nicht-starten": { type: "boolean" },
  neueste: { type: "boolean" },
  version: { type: "string" },
  caddy: { type: "boolean" },
} as const;

/** Für welche Befehle eine Option gilt, für die Meldung bei einem anderen */
function giltFuer(option: string): string {
  if (option === "ja") return "loeschen";
  if (option === "json") return "neu, status und liste";
  if (option.startsWith("oidc-")) return "neu --sso und das erste portal";
  if (option === "neueste" || option === "version") return "neu und update";
  return option === "caddy" ? "update" : "neu";
}

type Werte = ReturnType<typeof parseArgs<{ options: typeof OPTIONEN; allowPositionals: true }>>["values"];

/** Meldungen von parseArgs auf Deutsch */
function argumente(args: string[]): { werte: Werte; positionen: string[] } {
  try {
    const { values, positionals } = parseArgs({ args, options: OPTIONEN, allowPositionals: true, strict: true });
    return { werte: values, positionen: positionals };
  } catch (error) {
    const { code, message } = error as { code?: string; message: string };
    const option = /'(-[^' ]+)/.exec(message)?.[1] ?? "";
    if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") abbrechen(`Unbekannte Option: ${option}`);
    if (code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE")
      abbrechen(message.includes("<value>") ? `${option} braucht einen Wert.` : `${option} nimmt keinen Wert.`);
    throw error;
  }
}

/**
 * Das Clientsecret aus genau einer Quelle: Datei oder Standardeingabe. Nicht als Argument, das stünde in der
 * Prozessliste und in der Shell-Historie, und nicht aus der Umgebung: Eine noch gesetzte Variable gälte unbemerkt
 * für die nächste Instanz. Ein Zeilenumbruch am Ende zählt nicht dazu.
 */
function clientSecret(werte: Werte, a: Abhaengigkeiten): string {
  const datei = werte["oidc-client-secret-file"];
  const ausEingabe = werte["oidc-client-secret-stdin"] === true;
  if (datei === undefined && !ausEingabe) abbrechen("--sso braucht das Clientsecret: --oidc-client-secret-file oder --oidc-client-secret-stdin.");
  if (datei !== undefined && ausEingabe) abbrechen("Das Clientsecret nur aus einer Quelle: --oidc-client-secret-file oder --oidc-client-secret-stdin.");
  const quelle = datei === undefined ? "--oidc-client-secret-stdin: die Standardeingabe" : `--oidc-client-secret-file: ${datei}`;
  let inhalt: string;
  try {
    inhalt = datei === undefined ? (a.eingabe ?? standardeingabe)() : readFileSync(datei, "utf8");
  } catch (error) {
    // Strg+C bei der verdeckten Eingabe ist ein Abbruch, kein Lesefehler
    if (error instanceof Error && error.name === "Abbruch") throw error;
    abbrechen(`${quelle} lässt sich nicht lesen.`);
  }
  const secret = inhalt.replace(/\r?\n$/, "");
  if (secret === "") abbrechen(`${quelle} ist leer.`);
  return secret;
}

function hatOidcOption(werte: Werte): boolean {
  return Object.keys(werte).some((o) => o.startsWith("oidc-"));
}

function ssoAngaben(werte: Werte, a: Abhaengigkeiten, befehl: "neu" | "portal"): SsoAngaben {
  const issuer = werte["oidc-issuer"];
  const clientId = werte["oidc-client-id"];
  if (!issuer || !clientId) {
    const wofuer = befehl === "portal" ? "portal braucht beim Einrichten" : "--sso braucht";
    abbrechen(`${wofuer} --oidc-issuer und --oidc-client-id.`);
  }
  return {
    issuer,
    clientId,
    clientSecret: clientSecret(werte, a),
    anzeigename: werte["oidc-name"] ?? "Authelia",
    gruppenClaim: werte["oidc-groups-claim"],
  };
}

/** portal: beim ersten Aufruf Domain und Anmeldedienst, danach nichts (nur der Abgleich) */
function portalAngaben(werte: Werte, positionen: string[], a: Abhaengigkeiten): PortalAngaben {
  if (positionen.length > 1) abbrechen("Aufruf: bun deploy/instanzen/haben-instanzen.ts portal [<domain> --oidc-issuer URL --oidc-client-id ID …]");
  const andere = Object.keys(werte).filter((o) => o !== "basis" && o !== "help" && !o.startsWith("oidc-"));
  if (andere[0] !== undefined) abbrechen(`--${andere[0]} gilt nur für ${giltFuer(andere[0])}.`);
  if (!hatOidcOption(werte)) return positionen[0] === undefined ? {} : { domain: positionen[0] };
  if (positionen[0] === undefined) abbrechen("--oidc-… nur zusammen mit der Domain des Firmenportals, beim ersten portal.");
  return { domain: positionen[0], sso: ssoAngaben(werte, a, "portal") };
}

/** Die Betreiber-Angaben (#949); `undefined`, wenn keine Option gesetzt ist */
function betreiberAus(werte: Werte): NeuAngaben["betreiber"] {
  const betreiber = {
    name: werte["betreiber-name"],
    supportUrl: werte["betreiber-support-url"],
    impressumUrl: werte["betreiber-impressum-url"],
    datenschutzUrl: werte["betreiber-datenschutz-url"],
  };
  return Object.values(betreiber).some((wert) => wert !== undefined) ? betreiber : undefined;
}

/** --version geprüft, undefined für das neueste Release (--neueste oder ohne Schalter) */
function versionAus(werte: Werte): string | undefined {
  if (werte.neueste && werte.version !== undefined) abbrechen("Entweder --neueste oder --version x.y.z.");
  return werte.version === undefined ? undefined : versionPruefen(werte.version);
}

/** update [<name> …] [--neueste | --version x.y.z] oder update --caddy; die Optionen von neu gelten hier nicht */
function updateAngaben(werte: Werte, positionen: string[]): UpdateAngaben {
  const fremd = Object.keys(werte).find((o) => !["basis", "help", "neueste", "version", "caddy"].includes(o));
  if (fremd !== undefined) abbrechen(`--${fremd} gilt nur für ${giltFuer(fremd)}.`);
  if (werte.caddy && positionen.length > 0) abbrechen("--caddy gilt für den gemeinsamen Caddy, ohne Instanznamen.");
  if (werte.caddy && (werte.neueste || werte.version !== undefined)) abbrechen("--caddy hebt nur den gemeinsamen Caddy an, ohne --neueste oder --version.");
  return { namen: positionen, version: versionAus(werte), caddy: werte.caddy === true };
}

function neuAngaben(werte: Werte, positionen: string[], a: Abhaengigkeiten): NeuAngaben {
  if (positionen.length !== 2) abbrechen("Aufruf: bun deploy/instanzen/haben-instanzen.ts neu <name> <domain> [Optionen]");
  if (werte.caddy) abbrechen("--caddy gilt nur für update.");
  const [name = "", domain = ""] = positionen;
  if (!werte.sso && hatOidcOption(werte)) abbrechen("--oidc-… nur zusammen mit --sso.");
  return {
    name,
    domain,
    herstellerId: werte["hersteller-id"],
    backupZeit: werte["backup-zeit"],
    fintsProduktId: werte["fints-produkt-id"],
    firmenname: werte.firmenname,
    ericHome: werte["eric-home"],
    betreiber: betreiberAus(werte),
    eigenerProxy: werte["eigener-proxy"] === true,
    starten: werte["nicht-starten"] !== true,
    version: versionAus(werte),
    sso: werte.sso ? ssoAngaben(werte, a, "neu") : undefined,
  };
}

export type Abhaengigkeiten = Omit<Kontext, "basis"> & {
  /** Liest die Standardeingabe bis zum Ende, für --oidc-client-secret-stdin; ohne Angabe standardeingabe() */
  eingabe?: () => string;
};

/** Führt einen Aufruf aus und gibt den Exit-Code zurück; Fehler stehen als „Fehler: …“ auf fehler */
export async function main(args: string[], a: Abhaengigkeiten): Promise<number> {
  try {
    const { werte, positionen } = argumente(args);
    if (werte.help || positionen[0] === "hilfe") {
      a.aus(HILFE);
      return 0;
    }
    const [befehl, ...rest] = positionen;
    if (befehl === undefined) {
      a.fehler(HILFE);
      return 1;
    }
    // Leer gesetzt wie nicht gesetzt (wie ${HABEN_INSTANZEN:-…}): resolve("") wäre das aktuelle Verzeichnis, also der Checkout
    const basis = werte.basis || a.shell.HABEN_INSTANZEN || resolve(a.shell.HOME || homedir(), "haben");
    if (werte.ja && befehl !== "loeschen") abbrechen("--ja gilt nur für loeschen.");
    if (werte.json && !["neu", "status", "liste"].includes(befehl)) abbrechen(`--json gilt nur für ${giltFuer("json")}.`);
    const k: Kontext = {
      ...a,
      basis: resolve(basis),
      aus: werte.json ? a.fehler : a.aus,
      json: werte.json ? (wert) => a.aus(JSON.stringify({ schema: 1, ...wert })) : undefined,
    };
    if (befehl === "neu") {
      await neu(k, neuAngaben(werte, rest, a));
      return 0;
    }
    if (befehl === "portal") {
      await portal(k, portalAngaben(werte, rest, a));
      return 0;
    }
    if (befehl === "update") {
      await update(k, updateAngaben(werte, rest));
      return 0;
    }
    const befehle: Record<string, (k: Kontext, namen: string[]) => Promise<void>> = {
      status,
      liste,
      firmen,
      entfernen,
      "backup-zeit": backupZeit,
      sperren: (k, namen) => sperren(k, namen, true),
      entsperren: (k, namen) => sperren(k, namen, false),
      export: exportieren,
      loeschen: (k, namen) => loeschen(k, namen, werte.ja === true),
    };
    const ausfuehren = befehle[befehl];
    if (!ausfuehren || !Object.hasOwn(befehle, befehl)) abbrechen(`Unbekannter Befehl: ${befehl} (neu, update, portal, ${Object.keys(befehle).join(", ")})`);
    const nurNeu = Object.keys(werte).filter((o) => !["basis", "help", "json", "ja"].includes(o));
    if (nurNeu[0] !== undefined) abbrechen(`--${nurNeu[0]} gilt nur für ${giltFuer(nurNeu[0])}.`);
    if (rest.length > 0 && ["status", "liste"].includes(befehl)) abbrechen(`${befehl} nimmt keine weiteren Angaben: ${rest.join(" ")}`);
    if (rest[0] && ["sperren", "entsperren", "export", "loeschen"].includes(befehl)) await exklusiv(k, rest[0], () => ausfuehren(k, rest));
    else await ausfuehren(k, rest);
    return 0;
  } catch (error) {
    a.fehler(`Fehler: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

/** HTTP-Status ohne Weiterleitungen, höchstens zehn Sekunden; null, wenn niemand antwortet */
async function abrufen(url: string): Promise<number | null> {
  try {
    return (await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10_000) })).status;
  } catch {
    return null;
  }
}

/** JSON einer Adresse, höchstens zehn Sekunden; null ohne Antwort, mit Fehlerstatus oder ohne JSON */
async function abrufenJson(url: string): Promise<unknown> {
  try {
    // GitHub verlangt einen User-Agent; sonst geht nichts mit, wie in apps/web/src/server/modules/betrieb/neueste-version.ts
    const antwort = await fetch(url, { headers: { Accept: "application/vnd.github+json", "User-Agent": "Haben" }, signal: AbortSignal.timeout(10_000) });
    return antwort.ok ? await antwort.json() : null;
  } catch {
    return null;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), {
    vorlagen: fileURLToPath(new URL("..", import.meta.url)),
    ausfuehren: bunAusfuehren,
    shell: process.env,
    abrufen,
    abrufenJson,
    schlafen: (ms) => new Promise((r) => setTimeout(r, ms)),
    warten: 300,
    takt: 5,
    aus: (zeile) => console.log(zeile),
    fehler: (zeile) => console.error(zeile),
  });
}
