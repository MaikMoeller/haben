import { LINE_DETAIL_MAX, LIST_LINE } from "@haben/core";

/*
 * Pflichtfelder eines Artikels (#1142), etwa „Seriennummer“: Jede Rechnungsposition mit dem Artikel braucht dazu einen Wert,
 * sonst lässt sie sich nicht festschreiben. Der Wert steht als eigene Zeile „Seriennummer: ABC123“ in der Beschreibung der
 * Position (BT-154) und nur dort. So geht er ohne eigenes Feld auf Blatt und E-Rechnung, in Suche, Kopien und Lieferscheine
 * mit, und ein Text, der die Zeile schon enthält, zählt genauso wie das ausgefüllte Feld.
 */

export const PFLICHTFELDER_MAX = 10;
export const PFLICHTFELD_NAME_MAX = 60;
/** So lang darf ein Wert über die REST-API sein; im Editor begrenzt ihn nur die Beschreibung */
export const PFLICHTFELD_WERT_MAX = 500;

/** Text ohne Unterschied zwischen Groß- und Kleinschreibung, Zeilenumbrüchen und doppelten Leerzeichen */
export const vergleichbar = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

/** Warum sich ein Pflichtfeld nicht so nennen lässt; null = es geht. `andere`: die übrigen Namen am selben Artikel */
export function pflichtfeldNameFehler(name: string, andere: readonly string[]): string | null {
  if (name.trim() === "") return "Gib dem Pflichtfeld einen Namen oder entferne es.";
  // Am ersten Doppelpunkt der Zeile endet der Name, und Listen- und Formatierungszeichen läse das Blatt als Auszeichnung
  if (/[:*_`\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) return "Lass im Namen Doppelpunkt, * _ ` und Zeilenumbruch weg.";
  if (LIST_LINE.test(name.trim())) return "Beginne den Namen nicht mit „-“ oder „1.“, das wäre auf dem Beleg eine Liste.";
  if (name.trim().length > PFLICHTFELD_NAME_MAX) return `Kürze den Namen auf höchstens ${PFLICHTFELD_NAME_MAX} Zeichen.`;
  return andere.some((anderer) => vergleichbar(anderer) === vergleichbar(name)) ? "Wähle einen anderen Namen, diesen gibt es schon." : null;
}

export interface PflichtfeldArtikel {
  number: string;
  description: string;
  descriptionEn: string;
  requiredFields: readonly string[];
}

type PflichtfeldPosition = { itemNumber?: string | null; description: string };

/**
 * Pflichtfelder einer Position: die des Artikels mit ihrer Artikelnummer. Die Nummer ist im Katalog nicht eindeutig: Bei
 * mehreren zählt der mit derselben Bezeichnung; passt keine, gelten die Felder aller. `articles` ohne archivierte.
 */
export function pflichtfelderDer(line: PflichtfeldPosition, articles: readonly PflichtfeldArtikel[]): string[] {
  const nummer = line.itemNumber?.trim();
  if (!nummer) return [];
  const mitNummer = articles.filter((article) => article.number === nummer);
  const bezeichnung = vergleichbar(line.description);
  const gleiche = mitNummer.filter((article) => [article.description, article.descriptionEn].some((text) => vergleichbar(text) === bezeichnung));
  const namen = (gleiche.length > 0 ? gleiche : mitNummer).flatMap((article) => article.requiredFields);
  return [...new Map(namen.map((name) => [vergleichbar(name), name])).values()];
}

/**
 * Beschreibung einer Position in ihren übrigen Text und die Werte der Pflichtfelder zerlegt, in der Reihenfolge von `namen`;
 * "" = fehlt. Steht ein Feld mehrmals darin, kommen alle Werte mit, damit beim Zusammensetzen keiner verloren geht.
 */
export function beschreibungTeilen(detail: string, namen: readonly string[]): { text: string; werte: string[] } {
  if (namen.length === 0) return { text: detail, werte: [] };
  const stelle = new Map(namen.map((name, i) => [vergleichbar(name), i]));
  const gefunden = namen.map((): string[] => []);
  const zeilen = detail.split("\n");
  const felder = zeilen.map((zeile) => {
    const trenner = zeile.indexOf(":");
    const i = trenner < 0 ? undefined : stelle.get(vergleichbar(zeile.slice(0, trenner)));
    // Nur das Leerzeichen hinter dem Doppelpunkt: Beim Tippen steht am Ende auch einmal eines
    return i === undefined ? null : { i, wert: zeile.slice(trenner + 1).replace(/^ /, "") };
  });
  const text = zeilen.filter((_, z) => {
    const feld = felder[z];
    if (!feld) return true;
    // Ohne Wert ist die Zeile ein Platzhalter, über einer Liste aber deren Überschrift, etwa „Lieferumfang:“
    if (!feld.wert.trim()) return LIST_LINE.test(zeilen[z + 1] ?? "");
    gefunden[feld.i]!.push(feld.wert);
    return false;
  });
  return { text: text.join("\n"), werte: gefunden.map((werte) => werte.join(", ")) };
}

/** Gegenstück zu `beschreibungTeilen`: die Werte als Zeilen „Name: Wert“ unter dem Text, leere ohne Zeile */
export function beschreibungAus(text: string, namen: readonly string[], werte: readonly string[]): string {
  const zeilen = namen.flatMap((name, i) => (werte[i]?.trim() ? [`${name}: ${werte[i]}`] : []));
  if (zeilen.length === 0) return text;
  return [...(text ? [text] : []), ...zeilen].join("\n");
}

/** Beschreibung mit geänderten Werten; was `werte` nicht nennt, bleibt */
export function mitPflichtwerten(detail: string, namen: readonly string[], werte: readonly (string | undefined)[]): string {
  const bisher = beschreibungTeilen(detail, namen);
  return beschreibungAus(
    bisher.text,
    namen,
    namen.map((_, i) => werte[i] ?? bisher.werte[i]!),
  );
}

/** Beschreibung mit den Werten, die in `bisher` schon stehen */
export const mitWertenAus = (bisher: string, detail: string, namen: readonly string[]) =>
  mitPflichtwerten(
    detail,
    namen,
    beschreibungTeilen(bisher, namen).werte.map((wert) => wert || undefined),
  );

/** Beschreibung ohne die Werte, die genauso in `vorgabe` stehen, dem Text ihres Artikels; eigene Angaben bleiben */
export function ohneVorgabe(detail: string, namen: readonly string[], vorgabe: string): string {
  const { text, werte } = beschreibungTeilen(detail, namen);
  const vorgaben = beschreibungTeilen(vorgabe, namen).werte;
  return beschreibungAus(
    text,
    namen,
    werte.map((wert, i) => (wert === vorgaben[i] ? "" : wert)),
  );
}

/** Beschreibung ohne die Zeilen der Pflichtfelder, etwa für die Kopie einer Position: Deren Seriennummer ist eine andere */
export const ohnePflichtwerte = (detail: string, namen: readonly string[]) => beschreibungTeilen(detail, namen).text;

/** Namen der Pflichtfelder, zu denen die Beschreibung keinen Wert nennt */
export function fehlendePflichtfelder(line: PflichtfeldPosition & { detail?: string | null }, articles: readonly PflichtfeldArtikel[]): string[] {
  const namen = pflichtfelderDer(line, articles);
  const { werte } = beschreibungTeilen(line.detail ?? "", namen);
  return namen.filter((_, i) => !werte[i]);
}

/** Wie viele Zeichen die Beschreibung mit allen Zeilen noch aufnimmt (LINE_DETAIL_MAX) */
export const nochPlatz = (detail: string) => Math.max(0, LINE_DETAIL_MAX - detail.length);
