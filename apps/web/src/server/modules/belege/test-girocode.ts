import { qrSvg } from "@haben/dokumente/qr";
import { datei } from "./test-text-pdf.ts";
import { RECHNUNG_IBAN } from "./test-iban-beleg.ts";

export const GIROCODE = ["BCD", "002", "1", "SCT", "", "Netzwerk Hosting GmbH", RECHNUNG_IBAN, "EUR119.90", "", "", "Kunde 4711"].join("\n");

/** QR-Codes als Vektorgrafik. Das PDF enthält weder Textebene noch Zahlungsdaten in Metadaten. */
export function qrPdf(...seiten: (string | string[])[]) {
  const objekte = ["<< /Type /Catalog /Pages 2 0 R >>", ""];
  const kinder = seiten.map((seiteMitCodes) => {
    const codes = typeof seiteMitCodes === "string" ? [seiteMitCodes] : seiteMitCodes;
    const daten = codes
      .map((text, i) => {
        const pixel = [...qrSvg(text, 4).matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map(([, x, y]) => `${x} ${y} 1 1 re`);
        return `q 3 0 0 -3 ${80 + 210 * i} 500 cm\n${pixel.join("\n")}\nf Q`;
      })
      .join("\n");
    const inhalt = objekte.push(`<< /Length ${daten.length} >>\nstream\n${daten}\nendstream`);
    const seite = objekte.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << >> /Contents ${inhalt} 0 R >>`);
    return `${seite} 0 R`;
  });
  objekte[1] = `<< /Type /Pages /Kids [${kinder.join(" ")}] /Count ${kinder.length} >>`;
  return datei(objekte, 1);
}
