import type { ArticleOption } from "../components/ArticleCombobox.tsx";
import { articleTexts, type LineState } from "./editor-lines.ts";
import { beschreibungTeilen, fehlendePflichtfelder, ohnePflichtwerte, ohneVorgabe, pflichtfelderDer } from "./pflichtfelder.ts";
import { duplizierePosition } from "./positionszeilen.ts";

// Pflichtfelder des Artikels (#1142) an den Positionen im Editor; ihre Werte stehen in `detail` (lib/pflichtfelder.ts)

/** Schlüssel eines Pflichtfelds der Position für useSubmitCheck; `feld` ist seine Stelle in `pflichtfelderDer` */
export const pflichtfeldSchluessel = (key: number, feld: number) => `pos-${key}-pflicht-${feld}`;

/** Fehler der Pflichtfelder aller Positionen, je Position und Feld ein Schlüssel; nötig erst zum Festschreiben */
export function pflichtfeldFehler(
  lines: readonly Pick<LineState, "key" | "itemNumber" | "description" | "detail">[],
  articles: readonly ArticleOption[],
  meldung = (name: string) => `${name} fehlt.`,
): Record<string, string | null> {
  return Object.fromEntries(
    lines.flatMap((line) => {
      const fehlend = fehlendePflichtfelder(line, articles);
      return pflichtfelderDer(line, articles).map((name, i) => [pflichtfeldSchluessel(line.key, i), fehlend.includes(name) ? meldung(name) : null]);
    }),
  );
}

/** Fehler der Pflichtfelder in einer Vorlage, wie sie der Server prüft (checkPflichtfelder): Als Entwurf oder angehalten braucht sie die Angaben nicht */
export const pflichtfelderDerVorlage = (
  { active, mode }: { active: boolean; mode: "entwurf" | "festschreiben" },
  lines: Parameters<typeof pflichtfeldFehler>[0],
  articles: readonly ArticleOption[],
) =>
  active && mode === "festschreiben"
    ? pflichtfeldFehler(lines, articles, (name) => `${name} fehlt. Die Vorlage schreibt sofort fest und braucht die Angabe.`)
    : {};

/** Vor dem Wechsel auf einen anderen Artikel: Werte, die nur der Text des bisherigen mitgebracht hat, gelten für den neuen nicht */
export const ohneVorgaben = (line: LineState, articles: readonly ArticleOption[], language: "de" | "en"): LineState => ({
  ...line,
  detail: articles
    .filter((article) => article.number !== "" && article.number === line.itemNumber)
    .reduce((detail, article) => ohneVorgabe(detail, article.requiredFields, articleTexts(article, language).detail), line.detail),
});

/** Kopie einer Position ohne die Werte der Pflichtfelder: Das zweite Gerät hat seine eigene Seriennummer */
export function duplizierePositionOhneWerte(lines: LineState[], key: number, neuerKey: number, articles: readonly ArticleOption[]): LineState[] {
  return duplizierePosition(lines, key, neuerKey).map((line) =>
    line.key === neuerKey ? { ...line, detail: ohnePflichtwerte(line.detail, pflichtfelderDer(line, articles)) } : line,
  );
}

/** Texte und Pflichtfelder für einen neuen Artikel aus einer Position: Die Seriennummer dieses einen Geräts gehört nicht in den Katalog */
export function artikelAusPosition(line: Pick<LineState, "itemNumber" | "description" | "detail">, articles: readonly ArticleOption[]) {
  const requiredFields = pflichtfelderDer(line, articles);
  return { detail: beschreibungTeilen(line.detail, requiredFields).text, requiredFields };
}
