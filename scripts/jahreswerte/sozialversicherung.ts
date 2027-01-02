/*
 * Sozialversicherungsrechengrößen-Verordnung des nächsten Jahres. gesetze-im-internet.de legt jede Jahresverordnung
 * unter /svbezgrv_<Jahr>/ ab (2023 bis 2027 so vorhanden). Der Titel des Inhaltsverzeichnisses beginnt mit
 * „SVBezGrV <Jahr>“, 2027 mit „Sozialversicherungsrechengrößen-Verordnung 2027“. Ein Jahr, das es noch nicht gibt,
 * antwortet mit 404 (svbezgrv_2027 bis 31.12.2026). Die Verordnung erscheint zuerst im Bundesgesetzblatt,
 * gesetze-im-internet.de folgt später.
 */
import { abrufen, befund, beschreibe, type Ergebnis, type Holen, LEER, SKILL_JAHRESWERTE, text, warnung, zusammen } from "./abruf.ts";

export const svUrl = (jahr: number) => `https://www.gesetze-im-internet.de/svbezgrv_${jahr}/`;

const DOKU_SV = `${SKILL_JAHRESWERTE}#sozialversicherung`;

export interface SvStand {
  heute: Date;
  /** Jahre mit Werten in `SV_JAHRE` (packages/core/src/sozialversicherung/index.ts) */
  hinterlegt: readonly number[];
}

/** Laufendes und nächstes Jahr, soweit Haben sie noch nicht hat */
export async function pruefeSozialversicherung(stand: SvStand, holen: Holen): Promise<Ergebnis> {
  const jahr = stand.heute.getFullYear();
  const offen = [jahr, jahr + 1].filter((j) => !stand.hinterlegt.includes(j));
  return zusammen(await Promise.all(offen.map((j) => pruefeJahr(j, holen))));
}

async function pruefeJahr(jahr: number, holen: Holen): Promise<Ergebnis> {
  const a = await abrufen(holen, svUrl(jahr));
  if (a.art === "antwort" && a.status === 404) return LEER;
  if (a.art === "fehler" || a.status !== 200) return warnung(`Sozialversicherung ${jahr}: ${svUrl(jahr)} nicht erreichbar (${beschreibe(a)})`);
  if (!new RegExp(`<title>\\s*(SVBezGrV|Sozialversicherungsrechengrößen-Verordnung) ${jahr}\\b`).test(text(a)))
    return warnung(`Sozialversicherung ${jahr}: ${svUrl(jahr)} ist nicht die erwartete Verordnung`);
  return befund({
    schluessel: `sv-${jahr}`,
    titel: `Minijob-Werte für ${jahr} prüfen`,
    text: [
      `Die Sozialversicherungsrechengrößen-Verordnung ${jahr} steht auf gesetze-im-internet.de: ${svUrl(jahr)}`,
      "",
      `Haben hat für ${jahr} noch keine Werte (\`SV_JAHRE\` in \`packages/core/src/sozialversicherung/index.ts\`) und rechnet die Minijob-Abgaben ${jahr} deshalb nicht.`,
      "",
      `Die Werte für gewerbliche Minijobs bei der Minijob-Zentrale und in den amtlichen Quellen nachsehen, \`SV_${jahr}\` in \`werte.ts\` anlegen und Beispielrechnungen als Tests aufnehmen. Schritte in [Skill jahreswerte, „Sozialversicherung“](${DOKU_SV}).`,
    ].join("\n"),
  });
}
