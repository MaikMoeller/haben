import { XMLParser } from "fast-xml-parser";

/*
 * Gemeinsame Grundlage für die beiden Leser von xlsx-Dateien (Accountable-Export, easybank-Kreditkarte). Ein vollständiger
 * xlsx-Leser (Formeln, Formate, verbundene Zellen) wäre dafür zu viel. Gelesen werden Zellwerte, geteilte Zeichenketten
 * (`sharedStrings.xml`) und eingebettete Zeichenketten (`inlineStr`). Alles kommt als Text heraus, damit „0490“ seine führende
 * Null behält; `zahl` sagt, ob die Datei eine Zahlenzelle enthält, die Excel nach 15 Stellen rundet.
 */

/** Die entpackten Dateien einer xlsx-Datei: Pfad im Archiv → Bytes */
export type XlsxFiles = Record<string, Uint8Array>;

export interface XlsxZelle {
  text: string;
  zahl: boolean;
}

/** Ein XML-Knoten, wie ihn fast-xml-parser liefert */
type XmlNode = Record<string, unknown>;

const decoder = new TextDecoder("utf-8");

// Nur die gelesenen Attribute und kein Pfad je Knoten: Sonst wächst die Zeit mit Attributen mal Textstücken und mit der Länge der Namen
const parser = new XMLParser({
  ignoreAttributes: (name) => !["name", "id", "Id", "Target", "r", "t"].includes(name),
  attributeNamePrefix: "",
  jPath: false,
  // `r:id` heißt nach dem Entfernen des Präfixes `id`
  removeNSPrefix: true,
  // Werte bleiben Text: sonst würde aus „0490“ die Zahl 490 und aus 45.49 ein Float
  parseTagValue: false,
  parseAttributeValue: false,
  // Leerzeichen zwischen formatierten Teilen einer Zelle gehören zum Text; die Ränder der ganzen Zelle schneidet cellValue ab
  trimValues: false,
  attributeValueProcessor: (_name, wert) => wert.trim(),
  isArray: (name) => name === "sheet" || name === "row" || name === "c" || name === "si" || name === "Relationship",
});

/**
 * Die Zeilen eines Sheets in Dateireihenfolge, jede Zelle an ihrer Spalte. Gesucht wird das Sheet über seinen Namen in
 * `xl/workbook.xml`, mit `null` das erste. Fehlt es, ist das Ergebnis leer.
 */
export function xlsxZeilen(files: XlsxFiles, sheetName: string | null): (XlsxZelle | null)[][] {
  const path = sheetPathOf(files, sheetName);
  const sheetFile = path ? files[path] : undefined;
  if (!sheetFile) return [];
  const shared = sharedStrings(files["xl/sharedStrings.xml"]);
  return children(first(sheetFile, "worksheet", "sheetData"), "row").map((row) => cellsOf(row, shared));
}

/** Die breiteste Tabelle hat 25 Spalten. Ohne Grenze legte eine einzige Zelle weit rechts Milliarden leerer Zellen davor an */
const MAX_SPALTEN = 100;

/** Zellen einer Zeile, einsortiert nach Spalte; Lücken im XML bleiben leer */
function cellsOf(row: XmlNode, shared: string[]): (XlsxZelle | null)[] {
  const cells: (XlsxZelle | null)[] = [];
  for (const cell of children(row, "c")) {
    const index = columnIndex(String(cell.r ?? ""));
    if (index === 0 || index > MAX_SPALTEN) continue;
    while (cells.length < index) cells.push(null);
    const zahl = (cell.t === undefined || cell.t === "n") && cell.v !== undefined;
    cells[index - 1] = { text: cellValue(cell, shared), zahl };
  }
  return cells;
}

function cellValue(cell: XmlNode, shared: string[]): string {
  const type = typeof cell.t === "string" ? cell.t : "";
  // inlineStr trägt den Text in <is><t>, teils in mehrere <r>-Läufe zerlegt
  if (type === "inlineStr") return textOf(cell.is).trim();
  const raw = cell.v === undefined || cell.v === null ? "" : String(cell.v).trim();
  // t="s" ist ein Verweis auf sharedStrings.xml
  if (type === "s") return (shared[Number(raw)] ?? "").trim();
  // t="b" ist ein Wahrheitswert, 1 oder 0
  if (type === "b") return raw === "1" ? "TRUE" : "FALSE";
  return raw;
}

/** Alle Textknoten unter einem Knoten; `<t>` und die Läufe `<r>` zählen, Formate nicht */
function textOf(node: unknown): string {
  if (node === null || node === undefined) return "";
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return Object.entries(node as XmlNode)
    .filter(([key]) => key === "t" || key === "r")
    .map(([, value]) => textOf(value))
    .join("");
}

function sharedStrings(file: Uint8Array | undefined): string[] {
  if (!file) return [];
  return children(first(file, "sst"), "si").map((entry) => textOf(entry).trim());
}

/** Pfad des Sheets im ZIP; gesucht über `xl/workbook.xml` und dessen Beziehungen. Ohne Namen gilt das erste Sheet */
function sheetPathOf(files: XlsxFiles, name: string | null): string | null {
  const sheets = children(first(files["xl/workbook.xml"], "workbook", "sheets"), "sheet");
  const sheet = name === null ? sheets[0] : sheets.find((entry) => entry.name === name);
  if (!sheet) return null;
  // `r:id="rId1"` heißt nach removeNSPrefix `id`
  const id = typeof sheet.id === "string" ? sheet.id : "";
  const relation = children(first(files["xl/_rels/workbook.xml.rels"], "Relationships"), "Relationship").find((entry) => entry.Id === id);
  const target = typeof relation?.Target === "string" ? relation.Target : "";
  if (!target) return null;
  const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
  return path.replace(/\/\.\//g, "/");
}

/** Spaltenbuchstaben aus einer Zelladresse: `AB12` → 28, ohne Buchstaben → 0 */
function columnIndex(ref: string): number {
  const letters = /^([A-Za-z]+)/.exec(ref)?.[1]?.toUpperCase() ?? "";
  return [...letters].reduce((index, letter) => index * 26 + (letter.charCodeAt(0) - 64), 0);
}

/** Knoten entlang eines Pfades; das Ergebnis ist immer eine Liste */
function first(file: Uint8Array | undefined, ...path: string[]): XmlNode | null {
  if (!file) return null;
  const root = parser.parse(decoder.decode(file)) as XmlNode;
  return path.reduce<XmlNode | null>((current, key) => (current ? (children(current, key)[0] ?? null) : null), root);
}

/** Kindknoten unter einem Schlüssel, als Liste; Text- und Zahlenknoten fallen heraus */
function children(node: unknown, key: string): XmlNode[] {
  if (typeof node !== "object" || node === null) return [];
  const value = (node as XmlNode)[key];
  const list = Array.isArray(value) ? value : [value];
  return list.filter((entry): entry is XmlNode => typeof entry === "object" && entry !== null);
}
