/** Für Tests: PDFs mit Textschicht ohne weiteres Werkzeug (#329), dazu eine Seite wie aus dem Scanner (#2155) */

/** Kleinstes PDF mit Textschicht, je Eintrag eine Seite, bei mehreren Spalten steht erst die ganze linke im PDF */
export function textPdf(pages: (string | string[])[], breite = 595, winkel = 0): Uint8Array {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body);
  const catalog = add("<< /Type /Catalog /Pages 2 0 R >>");
  add("PAGES");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const kids: number[] = [];
  for (const text of pages) {
    const spalten = typeof text === "string" ? [text] : text;
    const stream = spalten
      .flatMap((spalte, x) =>
        spalte.split("\n").map((line, i) => `BT /F1 11 Tf ${50 + 250 * x} ${780 - i * 14} Td (${line.replace(/[()\\]/g, (c) => `\\${c}`)}) Tj ET`),
      )
      .join("\n");
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(
      add(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${breite} 842] /Rotate ${winkel} /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`,
      ),
    );
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  return datei(objects, catalog);
}

/**
 * Eine Seite, die nur aus einem Bild besteht, wie ein Scan in Farbe: Jedes Pixel weicht vom nächsten ab wie beim
 * Rauschen eines Sensors, aus einer festen Saat, damit die Datei jedes Mal dieselbe ist. Ein Streifen, so breit wie das
 * kleinste Seitenbild (600 Pixel): Dort kommt er ohne Vergrößerung an. Stark vergrößert (ab 1600 Pixeln) wiederholen
 * sich die Pixel, das JPEG ist dann nicht mehr deutlich kleiner, und der Baustein liefert ein PNG.
 */
export function scanPdf(): Uint8Array {
  const [breite, hoehe] = [600, 86];
  let saat = 4711;
  const rauschen = (): number => {
    saat = (saat * 1664525 + 1013904223) >>> 0;
    return 215 + ((saat >>> 24) % 32);
  };
  const daten = Array.from({ length: hoehe }, () => String.fromCharCode(...Array.from({ length: breite * 3 }, rauschen))).join("");
  const inhalt = "q 595 0 0 85 0 0 cm /Im Do Q";
  return datei(
    [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 85] /Resources << /XObject << /Im 5 0 R >> >> /Contents 4 0 R >>",
      `<< /Length ${inhalt.length} >>\nstream\n${inhalt}\nendstream`,
      `<< /Type /XObject /Subtype /Image /Width ${breite} /Height ${hoehe} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${daten.length} >>\nstream\n${daten}\nendstream`,
    ],
    1,
  );
}

/** Die Objekte als Datei, ab 1 in ihrer Reihenfolge nummeriert */
export function datei(objects: string[], catalog: number): Uint8Array {
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, (char) => char.charCodeAt(0));
}
