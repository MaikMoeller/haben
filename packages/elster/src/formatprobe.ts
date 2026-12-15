import { buildPostfachAnfrageXml, buildPostfachBestaetigungXml } from "./postfach.ts";
import type { ElsterClient } from "./types.ts";
import { datenartVersionFromXml } from "./xml.ts";

/**
 * Prüft die Nachrichten, deren Schemas Haben nicht aus der Jahresdokumentation kennt, sondern aus freien
 * Projekten (erica, viking): die des Postfachs. ERiC validiert sie lokal gegen
 * die eingebauten Schemas, ohne etwas zu senden. Veraltete Versionen oder Feldnamen fallen so sofort auf.
 */

export interface FormatProbeInput {
  datenlieferant: string;
  herstellerId: string;
  produktVersion: string;
}

export interface FormatProbe {
  name: string;
  xml: string;
}

/** Eine Probe je Nachricht, aufgebaut wie beim echten Senden (ohne Testmerker) */
export function formatProben(input: FormatProbeInput): FormatProbe[] {
  const base = { datenlieferant: input.datenlieferant, herstellerId: input.herstellerId, test: false };
  const postfach = { ...base, produktVersion: input.produktVersion };
  return [
    { name: "Postfach abfragen", xml: buildPostfachAnfrageXml(postfach) },
    { name: "Postfach-Abholung bestätigen", xml: buildPostfachBestaetigungXml(["fake-bereitstellung"], postfach) },
  ];
}

/** Texte aller Meldungen aus dem Rückgabepuffer von ERiC, ohne Doppelte */
export function ericMeldungen(responseXml: string): string[] {
  const texte = [...responseXml.matchAll(/<Text>([\s\S]*?)<\/Text>/g)].map((m) =>
    m[1]!
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim(),
  );
  return [...new Set(texte.filter(Boolean))];
}

export interface FormatProbeResult {
  name: string;
  datenartVersion: string;
  ok: boolean;
  code: number;
  message: string;
  meldungen: string[];
}

/** Validiert alle Proben der Nachrichten des Postfachs */
export function checkFormats(client: ElsterClient, input: FormatProbeInput): Promise<FormatProbeResult[]> {
  return validiereProben(client, formatProben(input));
}

/** Validiert die Proben nacheinander, ohne zu senden; mit EricProcessClient jede in einem eigenen ERiC-Prozess */
export async function validiereProben(client: ElsterClient, proben: readonly FormatProbe[]): Promise<FormatProbeResult[]> {
  const results: FormatProbeResult[] = [];
  for (const probe of proben) {
    const result = await client.validate(probe.xml);
    results.push({
      name: probe.name,
      datenartVersion: datenartVersionFromXml(probe.xml) ?? "?",
      ok: result.ok,
      code: result.code,
      message: result.message,
      meldungen: result.ok ? [] : ericMeldungen(result.responseXml),
    });
  }
  return results;
}
