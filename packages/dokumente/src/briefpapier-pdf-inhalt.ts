type ContentOperand =
  | { kind: "name"; value: string }
  | { kind: "number"; value: string }
  | { kind: "string"; bytes: number[] }
  | { kind: "array"; bytes: number[]; entries: number }
  | { kind: "other" };
const MAX_TYPE3_CONTENT_BYTES = 1_000_000;
const MAX_CONTENT_OPERANDS = 1_000;
const MAX_CONTENT_ARRAY_DEPTH = 100;
const MAX_GRAPHICS_STATE_DEPTH = 100;

function literalBytes(content: string, start: number, collect: boolean): { bytes: number[]; next: number } {
  const bytes: number[] = [];
  // let: depth zählt geschachtelte Klammern des PDF-Textstrings.
  let depth = 1;
  // let: index liest Escape-Sequenzen und Zeichen vorwärts.
  let index = start + 1;
  while (index < content.length && depth > 0) {
    const char = content[index++]!;
    if (char === "\\") {
      const escaped = content[index++];
      if (escaped === undefined) break;
      if (/[0-7]/.test(escaped)) {
        const octal =
          escaped +
          (content[index] && /[0-7]/.test(content[index]!) ? content[index++] : "") +
          (content[index] && /[0-7]/.test(content[index]!) ? content[index++] : "");
        if (collect) bytes.push(Number.parseInt(octal, 8) & 255);
      } else if (escaped === "n") {
        if (collect) bytes.push(10);
      } else if (escaped === "r") {
        if (collect) bytes.push(13);
      } else if (escaped === "t") {
        if (collect) bytes.push(9);
      } else if (escaped === "b") {
        if (collect) bytes.push(8);
      } else if (escaped === "f") {
        if (collect) bytes.push(12);
      } else if (escaped === "\r" || escaped === "\n") {
        if (escaped === "\r" && content[index] === "\n") index++;
      } else if (collect) bytes.push(escaped.charCodeAt(0) & 255);
    } else if (char === "(") {
      depth++;
      if (collect) bytes.push(40);
    } else if (char === ")") {
      if (--depth > 0 && collect) bytes.push(41);
    } else if (collect) bytes.push(char.charCodeAt(0) & 255);
  }
  return { bytes, next: index };
}

function hexBytes(content: string, start: number, collect: boolean): { bytes: number[]; next: number } {
  const digits: string[] = [];
  // let: index sucht die schließende Klammer des Hex-Textstrings.
  let index = start + 1;
  while (index < content.length && content[index] !== ">") {
    if (collect && !/\s|\0/.test(content[index]!)) digits.push(content[index]!);
    index++;
  }
  if (collect && digits.length % 2) digits.push("0");
  const bytes = Array.from({ length: digits.length / 2 }, (_, offset) => Number.parseInt(`${digits[offset * 2]}${digits[offset * 2 + 1]}`, 16));
  return { bytes, next: Math.min(content.length, index + 1) };
}

function skipInlineImage(content: string, start: number): number {
  const id = /(?:^|\s)ID(?:\s|$)/g;
  id.lastIndex = start;
  const marker = id.exec(content);
  if (!marker) return content.length;
  const dataStart = id.lastIndex;
  // let: end sucht den nächsten gültigen EI-Delimiter im Inline-Bild.
  let end = content.indexOf("EI", dataStart);
  while (end >= 0) {
    const whitespaceBefore = [0, 9, 10, 12, 13, 32].includes(content.charCodeAt(end - 1));
    const next = content[end + 2];
    const whitespaceAfter = next === undefined || [0, 9, 10, 12, 13, 32].includes(content.charCodeAt(end + 2));
    const delimiterAfter = next !== undefined && "()<>[]{}/%".includes(next);
    if (whitespaceBefore && (whitespaceAfter || delimiterAfter)) return end + 2;
    end = content.indexOf("EI", end + 2);
  }
  return content.length;
}

function addTextOperand(state: ParseZustand, bytes: number[]): void {
  const { operands, arrays } = state;
  const array = arrays.at(-1);
  if (array?.kind === "array") {
    array.entries++;
    if (array.entries > MAX_CONTENT_OPERANDS) {
      state.ungueltig = true;
      return;
    }
    for (const byte of bytes) array.bytes.push(byte);
  } else if (operands.length >= MAX_CONTENT_OPERANDS) state.ungueltig = true;
  else operands.push({ kind: "string", bytes });
}

function pruefeTextoperator(
  token: string,
  operands: ContentOperand[],
  schrift: string | undefined,
  pruefeGlyph: ((font: string, bytes: number[]) => boolean) | undefined,
): { schrift: string | undefined; fehlenderGlyph: boolean } {
  if (token === "Tf") {
    const resource = operands.at(-2);
    return { schrift: resource?.kind === "name" ? resource.value : undefined, fehlenderGlyph: false };
  }
  if (!["Tj", "TJ", "'", '"'].includes(token) || !schrift || !pruefeGlyph) return { schrift, fehlenderGlyph: false };
  const shown = operands.at(-1);
  const bytes = shown && "bytes" in shown ? shown.bytes : [];
  return { schrift, fehlenderGlyph: pruefeGlyph(schrift, bytes) };
}

function verschiebeOperand(token: string, operands: ContentOperand[], arrays: ContentOperand[]): void {
  if (/^[-+]?(?:\d*\.\d+|\d+\.?\d*)$/.test(token)) {
    if (!arrays.length) operands.push({ kind: "number", value: token });
  } else {
    operands.length = 0;
    arrays.length = 0;
    if (!["true", "false", "null"].includes(token)) operands.push({ kind: "other" });
  }
}

type ParseZustand = {
  operands: ContentOperand[];
  arrays: ContentOperand[];
  schriftStack: (string | undefined)[];
  font: string | undefined;
  missingFont: boolean;
  cmyk: boolean;
  missingGlyph: boolean;
  ungueltig: boolean;
};

function neuerParseZustand(): ParseZustand {
  return {
    operands: [],
    arrays: [],
    schriftStack: [],
    font: undefined,
    missingFont: false,
    cmyk: false,
    missingGlyph: false,
    ungueltig: false,
  };
}

function verarbeiteOperator(
  token: string,
  zustand: ParseZustand,
  inspectText: ((font: string, bytes: number[]) => boolean) | undefined,
  inspectFont: ((font: string) => boolean) | undefined,
): void {
  if (token === "q") {
    if (zustand.schriftStack.length >= MAX_GRAPHICS_STATE_DEPTH) zustand.ungueltig = true;
    else zustand.schriftStack.push(zustand.font);
    zustand.operands.length = 0;
    zustand.arrays.length = 0;
    return;
  }
  if (token === "Q") {
    if (zustand.schriftStack.length === 0) zustand.ungueltig = true;
    else zustand.font = zustand.schriftStack.pop();
    zustand.operands.length = 0;
    zustand.arrays.length = 0;
    return;
  }
  if ((token === "k" || token === "K") && zustand.operands.slice(-4).length === 4 && zustand.operands.slice(-4).every((operand) => operand.kind === "number")) {
    zustand.cmyk = true;
  }
  const textOperator = pruefeTextoperator(token, zustand.operands, zustand.font, inspectText);
  zustand.font = textOperator.schrift;
  if (token === "Tf" && textOperator.schrift && inspectFont?.(textOperator.schrift)) zustand.missingFont = true;
  zustand.missingGlyph ||= textOperator.fehlenderGlyph;
  if (zustand.operands.length >= MAX_CONTENT_OPERANDS) zustand.ungueltig = true;
  verschiebeOperand(token, zustand.operands, zustand.arrays);
}

function parseContentToken(
  content: string,
  startIndex: number,
  zustand: ParseZustand,
  inspectText: ((font: string, bytes: number[]) => boolean) | undefined,
  inspectFont: ((font: string) => boolean) | undefined,
): number {
  // let: index rückt beim Lesen eines Tokens vorwärts.
  let index = startIndex;
  const current = content[index]!;
  if (/\s|\0/.test(current)) return index + 1;
  if (current === "%") {
    while (index < content.length && content[index] !== "\n" && content[index] !== "\r") index++;
    return index;
  }
  if (current === "(" || (current === "<" && content[index + 1] !== "<")) {
    const parsed = current === "(" ? literalBytes(content, index, inspectText !== undefined) : hexBytes(content, index, inspectText !== undefined);
    addTextOperand(zustand, parsed.bytes);
    return Math.max(index + 1, parsed.next);
  }
  if (current === "/") {
    const start = ++index;
    while (index < content.length && !/[\s\0()[\]<>/%]/.test(content[index]!)) index++;
    if (zustand.operands.length >= MAX_CONTENT_OPERANDS) {
      zustand.ungueltig = true;
      return index;
    }
    const value = content.slice(start, index).replace(/#([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    zustand.operands.push({ kind: "name", value });
    return index;
  }
  if (current === "[") {
    if (zustand.arrays.length >= MAX_CONTENT_ARRAY_DEPTH || zustand.operands.length >= MAX_CONTENT_OPERANDS) {
      zustand.ungueltig = true;
      return index + 1;
    }
    const array: ContentOperand = { kind: "array", bytes: [], entries: 0 };
    zustand.operands.push(array);
    zustand.arrays.push(array);
    return index + 1;
  }
  if (current === "]") {
    zustand.arrays.pop();
    return index + 1;
  }
  if ((current === "<" && content[index + 1] === "<") || (current === ">" && content[index + 1] === ">")) return index + 2;
  if ("{}<>".includes(current)) return index + 1;

  const start = index;
  while (index < content.length && !/[\s\0()[\]<>/%]/.test(content[index]!)) index++;
  if (index === start) return index + 1;
  const token = content.slice(start, index);
  if (token === "BI") {
    zustand.operands.length = 0;
    zustand.arrays.length = 0;
    return skipInlineImage(content, index);
  }
  verarbeiteOperator(token, zustand, inspectText, inspectFont);
  return index;
}

export function parseContent(
  content: string,
  inspectText?: (font: string, bytes: number[]) => boolean,
  inspectFont?: (font: string) => boolean,
): { cmyk: boolean; missingGlyph: boolean; missingFont: boolean; ungueltig: boolean } {
  if (inspectText && content.length > MAX_TYPE3_CONTENT_BYTES) return { cmyk: false, missingGlyph: false, missingFont: false, ungueltig: true };
  const zustand = neuerParseZustand();
  // let: index bewegt den Cursor vorwärts durch den PDF-Inhaltsstream.
  let index = 0;
  while (index < content.length && !zustand.ungueltig) index = parseContentToken(content, index, zustand, inspectText, inspectFont);
  if (zustand.schriftStack.length > 0 || zustand.arrays.length > 0) zustand.ungueltig = true;
  return { cmyk: zustand.cmyk, missingGlyph: zustand.missingGlyph, missingFont: zustand.missingFont, ungueltig: zustand.ungueltig };
}

/** Erkennt CMYK-Farboperatoren, nicht aber Treffer in Kommentaren, Strings oder Inline-Bilddaten. */
export function hatCmykOperator(content: string): boolean {
  return parseContent(content).cmyk;
}
