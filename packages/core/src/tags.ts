/*
 * Tags (#2377): flache Ordnungshilfe an Kontakten, später an Belegen, Rechnungen und Angeboten. Hier steht, was ohne
 * Datenbank geht: einen getippten Namen angleichen, zwei Namen vergleichen, in Tags suchen und sie sortieren. Die
 * Datenbank prüft dieselben Regeln noch einmal (Prüfung `tags_name`, eindeutiger Index über `lower(name)`).
 */

/** Längster Name in Zeichen, nicht UTF-16-Einheiten, wie `char_length` in der Prüfung `tags_name` */
export const TAG_NAME_MAX = 40;

export interface TagRef {
  id: string;
  name: string;
}

/**
 * Ein getippter Name, wie er gespeichert wird: ohne Leerraum an den Enden, innen je ein Leerzeichen, ohne „#“ davor (die
 * Schnellsuche nimmt „#Tag“ als Suche nach einem Tag). Ob er gültig ist, sagt `tagNameProblem`.
 */
export function tagName(text: string): string {
  // Rauten und Leerraum davor in einem Zug, sonst ergäbe „# #VIP“ erst „#VIP“ und angeglichen noch einmal „VIP“
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[#\s]+/, "");
}

/** Warum ein angeglichener Name nicht geht, als Satz für die Oberfläche; null: er geht */
export function tagNameProblem(name: string): string | null {
  if (name === "") return "Der Tag braucht einen Namen.";
  if ([...name].length > TAG_NAME_MAX) return `Ein Tag hat höchstens ${TAG_NAME_MAX} Zeichen.`;
  if (name.includes(",")) return "Ein Tag enthält kein Komma; Kommas trennen Tags im Export.";
  return null;
}

/**
 * Ein Name aus einem anderen Programm oder einer Datei, so angeglichen, dass er gilt: Kommas werden zu Leerzeichen, was
 * über 40 Zeichen steht, fällt weg. null: Es bleibt kein Name übrig. Im Formular gilt das nicht, dort meldet
 * `tagNameProblem` den Fehler und die Person entscheidet.
 */
export function fitTagName(text: string): string | null {
  const name = tagName(text.replaceAll(",", " "));
  // Abgeschnitten wird nach Zeichen wie in der Prüfung; steht dort ein Leerzeichen, endet der Name davor
  return [...name].slice(0, TAG_NAME_MAX).join("").trim() || null;
}

/**
 * Schlüssel für die Eindeutigkeit, wie `lower(name)` im Index `tags_name_key`: „Messe“ und „messe“ sind derselbe Tag. Bei
 * wenigen Zeichen („İ“, Schluss-Sigma) schreibt Postgres anders klein als JavaScript; maßgeblich ist dort die Datenbank
 * (`ensureTags`), hier nur die Auswahl im Feld.
 */
export const tagKey = (name: string) => tagName(name).toLowerCase();

/** Derselbe Tag, ohne Rücksicht auf Groß- und Kleinschreibung und Leerraum */
export const sameTag = (a: string, b: string) => tagKey(a) !== "" && tagKey(a) === tagKey(b);

/** Der Tag, der genau so heißt; Enter im Feld wählt ihn, statt einen zweiten anzulegen */
export function findTag<T extends TagRef>(tags: readonly T[], text: string): T | undefined {
  return tags.find((tag) => sameTag(tag.name, text));
}

const collator = new Intl.Collator("de", { sensitivity: "base", numeric: true });

/** Von A bis Z, Umlaute wie im Telefonbuch, Zahlen der Größe nach („Projekt 2“ vor „Projekt 10“) */
export function sortTags<T extends TagRef>(tags: readonly T[]): T[] {
  return [...tags].sort((a, b) => collator.compare(a.name, b.name) || a.id.localeCompare(b.id));
}

/** Vergleichsform der Suche: „Bäckerei“ findet sich mit „backerei“, „Straße“ mit „strasse“ */
const fold = (text: string) =>
  text
    .toLocaleLowerCase("de")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .trim();

/**
 * Tags, deren Name den Suchtext enthält: erst die, die damit beginnen, dann die übrigen, je von A bis Z. Ein leerer
 * Suchtext findet alle.
 */
export function searchTags<T extends TagRef>(tags: readonly T[], query: string): T[] {
  const needle = fold(tagName(query));
  const sorted = sortTags(tags);
  if (needle === "") return sorted;
  const front: T[] = [];
  const rest: T[] = [];
  for (const tag of sorted) {
    const name = fold(tag.name);
    if (name.startsWith(needle)) front.push(tag);
    else if (name.includes(needle)) rest.push(tag);
  }
  return [...front, ...rest];
}
