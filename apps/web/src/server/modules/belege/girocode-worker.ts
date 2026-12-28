import UPNG from "@pdf-lib/upng";
import jsQR from "jsqr";

declare const Bun: {
  Image: new (
    bytes: Uint8Array,
    limits: { maxPixels: number },
  ) => {
    resize(width: number, height: number, options: { fit: "inside"; withoutEnlargement: boolean }): { png(): { bytes(): Promise<Uint8Array> } };
  };
};

// Nur das von MuPDF oder Bun neu erzeugte, verkleinerte PNG an den Decoder geben. jsQR braucht RGBA-Pixel.
async function lesen({ bild, pdf }: { bild: string; pdf: boolean }) {
  const bytes = Buffer.from(bild, "base64");
  const png = pdf ? bytes : await new Bun.Image(bytes, { maxPixels: 32_000_000 }).resize(1800, 1800, { fit: "inside", withoutEnlargement: true }).png().bytes();
  const daten = UPNG.decode(new Uint8Array(png).buffer);
  if (daten.width > 1800 || daten.height > 1800) return null;
  const [rgba] = UPNG.toRGBA8(daten);
  if (!rgba) return null;
  const pixel = new Uint8ClampedArray(rgba);
  const ganzerCode = suche(pixel, daten.width, daten.height);
  if (ganzerCode) return ganzerCode;
  // Stehen GiroCode und Zahlungslink nebeneinander, verwechselt jsQR ihre Eckmarken. Noch einmal je
  // Bildhälfte suchen. Zusammen höchstens die doppelte Pixelfläche, im selben Zeit- und Speicherbudget.
  const breite = Math.floor(daten.width / 2);
  if (!breite) return null;
  const haelfte = new Uint8ClampedArray(breite * daten.height * 4);
  for (const x of [0, daten.width - breite]) {
    // let: Zeilennummer als Cursor in beiden Pixelpuffern, ohne ein weiteres Array für die Zeilen anzulegen
    for (let y = 0; y < daten.height; y++) {
      const start = (y * daten.width + x) * 4;
      haelfte.set(pixel.subarray(start, start + breite * 4), y * breite * 4);
    }
    const code = suche(haelfte, breite, daten.height);
    if (code) return code;
  }
  return null;
}

function suche(pixel: Uint8ClampedArray, breite: number, hoehe: number) {
  const qr = jsQR(pixel, breite, hoehe, { inversionAttempts: "dontInvert" });
  // Originalbytes behalten: Die Kodierung bestimmt der EPC-Kopf, nicht die UTF-8-Annahme des Decoders.
  if (!qr || qr.binaryData.length > 331 || String.fromCharCode(...qr.binaryData.slice(0, 3)) !== "BCD") return null;
  return qr.binaryData;
}

process.once("message", async (auftrag: Parameters<typeof lesen>[0]) => {
  const daten = await lesen(auftrag).catch(() => null);
  process.send?.({ daten }, undefined, {}, () => process.exit(0));
});
