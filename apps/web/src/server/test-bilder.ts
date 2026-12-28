import { crc32, deflateSync } from "node:zlib";

/*
 * Kleine Bilder für Tests (#3342): PNG in jeder Größe und Farbe, dazu ein JPEG und eines in CMYK, das sich nicht in ein
 * PDF/A einbetten lässt.
 */

const u32 = (wert: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(wert);
  return bytes;
};

/** Block einer PNG-Datei: Länge, Art, Inhalt, Prüfsumme (W3C PNG Specification, 5.3) */
function block(art: string, inhalt: Buffer): Buffer {
  const teil = Buffer.concat([Buffer.from(art, "latin1"), inhalt]);
  return Buffer.concat([u32(inhalt.length), teil, u32(crc32(teil))]);
}

/** Einfarbiges PNG; `farbe` unterscheidet zwei Bilder gleicher Größe */
export function testPng(breite: number, hoehe: number, farbe: [number, number, number] = [31, 111, 92]): Uint8Array {
  const zeile = Buffer.concat([Buffer.from([0]), ...Array.from({ length: breite }, () => Buffer.from(farbe))]);
  const kopf = Buffer.concat([u32(breite), u32(hoehe), Buffer.from([8, 2, 0, 0, 0])]);
  const signatur = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const daten = deflateSync(Buffer.concat(Array.from({ length: hoehe }, () => zeile)));
  return new Uint8Array(Buffer.concat([signatur, block("IHDR", kopf), block("IDAT", daten), block("IEND", Buffer.alloc(0))]));
}

const jpeg = (base64: string) => new Uint8Array(Buffer.from(base64, "base64"));

/** 6 × 8 Pixel, RGB */
export const TEST_JPEG = jpeg(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9lnN+gXz/2wBDARUXFx" +
    "4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wAARCAAIAAYDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAA" +
    "AAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAgT/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCcASF//9k=",
);

/** 6 × 8 Pixel, CMYK */
export const TEST_JPEG_CMYK = jpeg(
  "/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwAUDg8SDw0UEhASFxUUGB4yIR4cHB49LC4kMklATEtHQEZFUFpzYlBVbVZFRmSIZW13e4GCgU5gjZeMfZZzfoF8/8AAFAgACAAGBE" +
    "MRAE0RAFkRAEsRAP/EABUAAQEAAAAAAAAAAAAAAAAAAAYF/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAA4EQwBNAFkASwAAPwCmXkZW/9k=",
);
