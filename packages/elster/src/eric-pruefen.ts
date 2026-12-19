import { existsSync } from "node:fs";
import { ericLibraryPath, ericPluginPath } from "./eric.ts";
import { hatJahresPlugin } from "./eric-plugins.ts";
import { formatProben, validiereProben, type FormatProbe, type FormatProbeResult } from "./formatprobe.ts";
import { installedEricVersion } from "./install.ts";
import { EricProcessClient } from "./process-client.ts";
import { buildUstvaXml, ustvaDatenartVersion } from "./xml.ts";

/**
 * Prüft das eingebundene ERiC ohne Zertifikat, ohne Sendung und ohne Netz (`haben eric pruefen`, #3204): Lädt die
 * Bibliothek, findet sie das Prüf-Plugin der UStVA, nimmt sie die Hersteller-ID an? Dafür validiert ERiC eine
 * erfundene UStVA und die Format-Proben (formatprobe.ts), jede im eigenen Worker-Prozess. Keine Daten einer Firma.
 */

export interface EricPruefungInput {
  /** ERIC_HOME oder das heruntergeladene ERiC; null ohne ERiC */
  ericHome: string | null;
  /** ELSTER_HERSTELLER_ID */
  herstellerId: string | undefined;
  /** process.arch; ERiC gibt es nur für x64 */
  arch: string;
  workerPath?: string | undefined;
  workerCommand?: readonly string[] | undefined;
  /** Jahr der UStVA, deren Plugin geprüft wird */
  jahr: number;
  produktVersion: string;
}

export interface EricPruefung {
  /** true nur, wenn nichts fehlt und jede Probe durchläuft */
  ok: boolean;
  /** Was vor dem Start von ERiC fehlt; dann laufen keine Proben */
  fehler: string[];
  ericHome: string | null;
  /** Von Haben installierte Version; null bei einem von Hand eingebundenen ERiC */
  version: string | null;
  /** null: nicht geprüft oder aus der Antwort nicht zu erkennen */
  herstellerIdAngenommen: boolean | null;
  proben: FormatProbeResult[];
}

/** Erfunden: Steuernummer des Testfinanzamts 9198, Name und Anschrift eines Musters, alle Beträge 0 */
function testUstva(input: EricPruefungInput, herstellerId: string): FormatProbe {
  const xml = buildUstvaXml({
    period: { year: input.jahr, month: 1 },
    steuernummer13: "9198011310010",
    figures: { kz81: 0, kz86: 0, kz66: 0, kz83: 0 },
    datenlieferant: { name: "Erika Mustermann", strasse: "Musterstraße 1", plz: "12345", ort: "Musterstadt" },
    herstellerId,
    produktVersion: input.produktVersion,
    test: true,
  });
  return { name: "UStVA (erfundene Testmeldung)", xml };
}

/** Alles, was ERiC zum Start braucht, jeweils mit dem Namen dessen, was fehlt */
function voraussetzungen(input: EricPruefungInput): string[] {
  const fehler: string[] = [];
  if (!input.ericHome) {
    fehler.push("Kein ERiC gefunden: ERIC_HOME setzen oder ERiC in Haben unter Einstellungen › ELSTER › ERiC herunterladen.");
  } else {
    if (!existsSync(ericLibraryPath(input.ericHome))) fehler.push(`Bibliothek fehlt: ${ericLibraryPath(input.ericHome)}`);
    const datenart = ustvaDatenartVersion(input.jahr);
    if (!hatJahresPlugin(input.ericHome, datenart)) fehler.push(`Plugin fehlt: ${ericPluginPath(input.ericHome)}/libcheck${datenart}.so`);
  }
  if (input.arch !== "x64" && !input.workerCommand) {
    fehler.push(`ERiC gibt es nur für Linux x86_64: auf ${input.arch} ERIC_WORKER_COMMAND setzen (ELSTER auf arm64).`);
  }
  if (!input.herstellerId) fehler.push("Es fehlt die eigene Hersteller-ID (ELSTER_HERSTELLER_ID).");
  else if (!/^\d{5}$/.test(input.herstellerId)) fehler.push("ELSTER_HERSTELLER_ID ist ungültig: fünf Ziffern erwartet.");
  return fehler;
}

/** Angenommen, wenn die UStVA durchläuft; abgelehnt, wenn ERiC die Hersteller-ID in Meldung oder Fehlertext nennt */
function herstellerIdAngenommen(ustva: FormatProbeResult): boolean | null {
  if (ustva.ok) return true;
  return [ustva.message, ...ustva.meldungen].some((text) => /hersteller-?id/i.test(text)) ? false : null;
}

export async function pruefeEric(input: EricPruefungInput): Promise<EricPruefung> {
  const fehler = voraussetzungen(input);
  const version = input.ericHome ? await installedEricVersion(input.ericHome) : null;
  const basis = { ericHome: input.ericHome, version };
  if (fehler.length > 0 || !input.ericHome || !input.herstellerId) {
    return { ok: false, fehler, ...basis, herstellerIdAngenommen: null, proben: [] };
  }
  const client = new EricProcessClient({
    ericHome: input.ericHome,
    ...(input.workerPath ? { workerPath: input.workerPath } : {}),
    ...(input.workerCommand ? { workerCommand: input.workerCommand } : {}),
  });
  const proben = await validiereProben(client, [
    testUstva(input, input.herstellerId),
    ...formatProben({ datenlieferant: "Haben ERiC-Prüfung", herstellerId: input.herstellerId, produktVersion: input.produktVersion }),
  ]);
  return { ok: proben.every((p) => p.ok), fehler, ...basis, herstellerIdAngenommen: herstellerIdAngenommen(proben[0]!), proben };
}

const JA_NEIN = { true: "ja", false: "nein", null: "nicht geprüft" } as const;

export function ericPruefungAlsText(pruefung: EricPruefung): string {
  const zeilen = [
    `ERiC: ${pruefung.version ?? (pruefung.ericHome ? "von Hand eingebunden (keine Versionsdatei)" : "fehlt")}`,
    `Pfad: ${pruefung.ericHome ?? "–"}`,
    `Hersteller-ID angenommen: ${JA_NEIN[`${pruefung.herstellerIdAngenommen}`]}`,
    ...pruefung.fehler.map((f) => `✗ ${f}`),
  ];
  for (const p of pruefung.proben) {
    zeilen.push(`${p.ok ? "✓" : "✗"} ${p.name} (${p.datenartVersion}): ${p.code}${p.ok ? "" : ` ${p.message}`}`);
    for (const m of p.meldungen) zeilen.push(`    ${m}`);
  }
  zeilen.push(pruefung.ok ? "ERiC prüft ohne Fehler." : "ERiC-Prüfung fehlgeschlagen.");
  return zeilen.join("\n");
}
