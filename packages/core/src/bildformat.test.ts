import { describe, expect, it } from "vitest";
import { bildFormat, bildMasse, MAX_LOGO_BYTES } from "./bildformat.ts";

describe("bildFormat", () => {
  it("erkennt PNG und JPEG an der Signatur", () => {
    expect(bildFormat(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe("png");
    expect(bildFormat(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpg");
  });

  it("lehnt SVG, leere und zu kurze Dateien ab", () => {
    expect(bildFormat(new TextEncoder().encode("<svg xmlns="))).toBeNull();
    expect(bildFormat(new Uint8Array())).toBeNull();
    // Die Signatur allein genügt nicht: PNG braucht mehr als 8, JPEG mehr als 3 Byte
    expect(bildFormat(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBeNull();
    expect(bildFormat(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
  });

  it("verlangt für PNG die volle Signatur aus 8 Byte", () => {
    expect(bildFormat(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0]))).toBeNull();
    for (let i = 4; i < 8; i++) {
      const daten = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
      daten[i] = 0;
      expect(bildFormat(daten)).toBeNull();
    }
  });

  it("begrenzt Logos auf 1 MB", () => {
    expect(MAX_LOGO_BYTES).toBe(1024 * 1024);
  });
});

describe("bildMasse", () => {
  const u16 = (wert: number) => [wert >> 8, wert & 0xff];
  const png = (breite: number, hoehe: number) =>
    new Uint8Array([
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      0,
      0,
      0,
      13,
      0x49,
      0x48,
      0x44,
      0x52,
      0,
      0,
      ...u16(breite),
      0,
      0,
      ...u16(hoehe),
      8,
      6,
      0,
      0,
      0,
    ]);
  /** Rahmenkopf (SOF) nach T.81, Tabelle B.2: Länge, Genauigkeit, Höhe, Breite, Zahl der Farbanteile */
  const rahmen = (marke: number, breite: number, hoehe: number) => [0xff, marke, 0, 11, 8, ...u16(hoehe), ...u16(breite), 1, 1, 0x11, 0];
  const jpeg = (...teile: number[][]) => new Uint8Array([0xff, 0xd8, ...teile.flat()]);
  const app = (laenge: number) => [0xff, 0xe1, ...u16(laenge + 2), ...Array.from({ length: laenge }, () => 0xff)];

  it("liest PNG aus dem Kopfblock", () => {
    expect(bildMasse(png(800, 533))).toEqual({ breite: 800, hoehe: 533 });
  });

  it.each([0xc0, 0xc1, 0xc2])("liest JPEG aus dem Rahmenkopf %i, auch hinter Kameradaten und Füllbytes", (marke) => {
    expect(bildMasse(jpeg(rahmen(marke, 640, 480)))).toEqual({ breite: 640, hoehe: 480 });
    expect(bildMasse(jpeg(app(300), [0xff, 0xff], rahmen(marke, 640, 480)))).toEqual({ breite: 640, hoehe: 480 });
  });

  it("hält Huffman-Tabellen (X'FFC4') nicht für einen Rahmenkopf", () => {
    expect(bildMasse(jpeg([0xff, 0xc4, 0, 11, 8, 1, 1, 1, 1, 1, 1, 0x11, 0], rahmen(0xc0, 3, 2)))).toEqual({ breite: 3, hoehe: 2 });
  });

  it("liest JPEG hinter JFIF-Kopf, Quantisierungstabelle, Restart-Abstand und Kommentar", () => {
    const teil = (marke: number, laenge: number) => [0xff, marke, ...u16(laenge + 2), ...Array.from({ length: laenge }, () => 1)];
    expect(bildMasse(jpeg(teil(0xe0, 14), teil(0xdb, 65), teil(0xdd, 2), teil(0xfe, 9), rahmen(0xc0, 640, 480)))).toEqual({ breite: 640, hoehe: 480 });
  });

  it.each([0x00, 0x01, 0x02, 0xbf, 0xd0, 0xd7, 0xd8, 0xd9])("lehnt JPEG ab, wenn vor dem Rahmenkopf die Marke %i ohne Länge steht", (marke) => {
    expect(bildMasse(jpeg([0xff, marke, 0, 2], rahmen(0xc0, 16, 16)))).toBeNull();
    // Als Länge gelesen überspränge X'FFC0' den echten Rahmenkopf mit 5000 Pixeln bis zum zweiten mit 16
    const echt = rahmen(0xc0, 5000, 5000);
    const bisZumZweiten = Array.from({ length: 0xffc0 - echt.length }, () => 0);
    expect(bildMasse(jpeg([0xff, marke], echt, bisZumZweiten, rahmen(0xc0, 16, 16)))).toBeNull();
  });

  it("ohne lesbare Maße null: kein Bild, abgeschnitten, Rahmenkopf fehlt, Länge 0", () => {
    expect(bildMasse(new TextEncoder().encode("<svg xmlns="))).toBeNull();
    expect(bildMasse(png(800, 533).slice(0, 20))).toBeNull();
    expect(bildMasse(jpeg(app(10)))).toBeNull();
    expect(bildMasse(jpeg(rahmen(0xc0, 640, 480).slice(0, 6)))).toBeNull();
    expect(bildMasse(jpeg([0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
    expect(bildMasse(jpeg(app(4), [1, 2, 3, 4, 5, 6, 7, 8, 9]))).toBeNull();
  });
});
