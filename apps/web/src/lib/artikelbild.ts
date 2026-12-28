import { ARTIKELBILD_BYTES, ARTIKELBILD_PIXEL, type BildMasse } from "@haben/core";

/*
 * Bild eines Artikels (#3342) im Browser vorbereiten: auf das Höchstmaß verkleinern und neu schreiben. So darf es ein Foto
 * vom Handy sein, und Aufnahmeort und andere Angaben aus der Datei kommen nicht mit. Dieselben Grenzen prüft der Server.
 */

export const artikelbildUrl = (sha256: string) => `/api/artikelbild/${sha256}`;

const JPEG_GUETE = [0.85, 0.7, 0.5];

/** Größe nach dem Verkleinern, im Seitenverhältnis; kleinere Bilder bleiben, wie sie sind */
export function zielmasse({ breite, hoehe }: BildMasse): BildMasse {
  const faktor = Math.min(1, ARTIKELBILD_PIXEL / Math.max(breite, hoehe));
  return { breite: Math.max(1, Math.round(breite * faktor)), hoehe: Math.max(1, Math.round(hoehe * faktor)) };
}

/** Schreibt PNG als PNG und alles andere als JPEG, mit weniger Güte, bis die Datei in die Grenze passt */
export async function kleinGenug(typ: string, kodieren: (typ: string, guete?: number) => Promise<Blob>): Promise<Blob> {
  if (typ === "image/png") {
    const png = await kodieren(typ);
    if (png.size <= ARTIKELBILD_BYTES) return png;
  }
  for (const guete of JPEG_GUETE) {
    const jpeg = await kodieren("image/jpeg", guete);
    if (jpeg.size <= ARTIKELBILD_BYTES) return jpeg;
  }
  throw new Error("Das Bild ist auch verkleinert zu groß. Nimm ein anderes.");
}

function zeichnen(bild: ImageBitmap, typ: string, guete?: number): Promise<Blob> {
  const { breite, hoehe } = zielmasse({ breite: bild.width, hoehe: bild.height });
  const flaeche = document.createElement("canvas");
  flaeche.width = breite;
  flaeche.height = hoehe;
  const stift = flaeche.getContext("2d");
  if (!stift) return Promise.reject(new Error("Dein Browser kann das Bild nicht verkleinern."));
  // JPEG kennt keine Durchsicht: Dort steht das Papier, nicht Schwarz
  if (typ === "image/jpeg") {
    stift.fillStyle = "#fff";
    stift.fillRect(0, 0, breite, hoehe);
  }
  stift.imageSmoothingQuality = "high";
  stift.drawImage(bild, 0, 0, breite, hoehe);
  return new Promise((resolve, reject) =>
    flaeche.toBlob((datei) => (datei ? resolve(datei) : reject(new Error("Das Bild ließ sich nicht verkleinern."))), typ, guete),
  );
}

const dataUrl = (datei: Blob) =>
  new Promise<string>((resolve, reject) => {
    const leser = new FileReader();
    leser.onload = () => resolve(String(leser.result));
    leser.onerror = () => reject(new Error("Die Datei ließ sich nicht lesen."));
    leser.readAsDataURL(datei);
  });

/** Die gewählte Datei als fertiges Artikelbild: `data:`-Adresse für die Anzeige und zum Speichern */
export async function artikelbildAusDatei(datei: File): Promise<string> {
  // Dreht ein Foto nach seiner EXIF-Angabe, sonst läge ein Hochformat vom Handy auf der Seite
  const bild = await createImageBitmap(datei, { imageOrientation: "from-image" }).catch(() => {
    throw new Error("Das Bild ließ sich nicht lesen. Nimm ein PNG oder JPEG.");
  });
  try {
    return await dataUrl(await kleinGenug(datei.type, (typ, guete) => zeichnen(bild, typ, guete)));
  } finally {
    bild.close();
  }
}
