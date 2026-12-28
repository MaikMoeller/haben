import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PACKAGE_DIR } from "./typst-compiler.ts";

/*
 * Text, den Typst in PDF/A setzen kann (#3363): Für ein Zeichen ohne Glyphe bricht PDF/A ab. Wo der Text schon
 * unveränderlich gebucht ist (Kassenbuch), ließe er sich nicht mehr korrigieren; dort steht ein Ersatzzeichen. Auf dem
 * Rechner springen dafür Systemschriften ein, im Container nicht. Was geht, steht deshalb in der Schrift selbst.
 */

const FONT = join(PACKAGE_DIR, "fonts", "IBMPlexSans-Regular.ttf");
const REPLACEMENT = "□";
/** Ab dieser Länge ohne Leerzeichen darf ein Wort umbrechen, sonst schiebt es die Spalten übereinander */
const WORD_LENGTH = 18;
const ZERO_WIDTH_SPACE = "​";

const segmenter = new Intl.Segmenter("de", { granularity: "grapheme" });

const range = (start: number, end: number) => Array.from({ length: end - start + 1 }, (_, i) => start + i);

/** Codepunkte mit Glyphe aus der Tabelle „cmap“, Format 4 (OpenType-Spezifikation, cmap: Segment mapping to delta values) */
function readCodePoints(font: Buffer): ReadonlySet<number> {
  const tables = range(0, font.readUInt16BE(4) - 1).map((i) => 12 + i * 16);
  const record = tables.find((at) => font.toString("latin1", at, at + 4) === "cmap");
  if (record === undefined) throw new Error("Die Schrift hat keine Tabelle „cmap“.");
  const cmap = font.readUInt32BE(record + 8);
  const subtables = range(0, font.readUInt16BE(cmap + 2) - 1).map((i) => cmap + font.readUInt32BE(cmap + 4 + i * 8 + 4));
  const sub = subtables.find((at) => font.readUInt16BE(at) === 4);
  if (sub === undefined) throw new Error("Die Schrift hat keine Zeichentabelle im Format 4.");
  const size = font.readUInt16BE(sub + 6);
  const glyph = (segment: number, code: number) => {
    const start = font.readUInt16BE(sub + 16 + size + segment);
    const delta = font.readUInt16BE(sub + 16 + 2 * size + segment);
    const offsetAt = sub + 16 + 3 * size + segment;
    const offset = font.readUInt16BE(offsetAt);
    if (offset === 0) return (code + delta) % 0x10000;
    return font.readUInt16BE(offsetAt + offset + 2 * (code - start));
  };
  const codes = range(0, size / 2 - 1).flatMap((i) => {
    const end = font.readUInt16BE(sub + 14 + 2 * i);
    const start = font.readUInt16BE(sub + 16 + size + 2 * i);
    return start === 0xffff ? [] : range(start, end).filter((code) => glyph(2 * i, code) !== 0);
  });
  return new Set(codes);
}

const cache: { codePoints?: ReadonlySet<number> } = {};

const hasGlyphs = (segment: string) => {
  cache.codePoints ??= readCodePoints(readFileSync(FONT));
  const { codePoints } = cache;
  return [...segment].every((c) => codePoints.has(c.codePointAt(0)!));
};

const segments = (value: string) => [...segmenter.segment(value.normalize("NFC").replace(/\p{Cc}+/gu, " "))].map(({ segment }) => segment);

/** Ob Typst jedes Zeichen setzen kann, für Text, den ein festgeschriebener Beleg später unverändert an einen neuen weitergibt */
export const isPrintable = (value: string): boolean => segments(value).every(hasGlyphs);

/** Ersetzt Zeichen ohne Glyphe, etwa Emojis, und lässt sehr lange Wörter umbrechen */
export function printableText(value: string): string {
  const clean = segments(value)
    .map((segment) => (hasGlyphs(segment) ? segment : REPLACEMENT))
    .join("");
  return clean.replace(/\S{19,}/gu, (word) => word.match(new RegExp(`.{1,${WORD_LENGTH}}`, "gu"))!.join(ZERO_WIDTH_SPACE));
}
