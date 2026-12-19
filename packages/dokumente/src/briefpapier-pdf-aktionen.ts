import { PDFArray, PDFDict, PDFHexString, PDFName, PDFRawStream, PDFString, type PDFDocument, type PDFObject } from "pdf-lib";

const name = (value: string) => PDFName.of(value);
const GEFAEHRLICHE_SCHLUESSEL = ["AA", "OpenAction", "JavaScript", "JS", "Next", "EmbeddedFiles", "EmbeddedFile", "EF", "AF", "XFA", "RichMedia"] as const;
const URI_AKTIONS_SCHLUESSEL = new Set(["/S", "/URI", "/Type"]);

function sichereUriAktion(object: PDFDict): boolean {
  const subtype = object.lookupMaybe(name("S"), PDFName);
  if (subtype?.toString() !== "/URI") return false;

  const type = object.lookupMaybe(name("Type"), PDFName);
  if (type && type.toString() !== "/Action") return false;
  if (object.entries().some(([key]) => !URI_AKTIONS_SCHLUESSEL.has(key.toString()))) return false;

  const uri = pdfStringText(object, "URI");
  const hatSteuerzeichen = uri?.split("").some((zeichen) => zeichen.charCodeAt(0) <= 0x20 || zeichen.charCodeAt(0) === 0x7f);
  return typeof uri === "string" && !hatSteuerzeichen && /^(?:https?:\/\/|mailto:)/i.test(uri);
}

/** Liest PDF-Textstrings unabhängig davon, ob sie als Literal oder hexadezimal gespeichert sind. */
export function pdfStringText(object: PDFDict, key: string): string | undefined {
  try {
    const value = object.lookupMaybe(name(key), PDFString);
    if (value) return value.decodeText();
  } catch {
    // Ein Hex-String ist kein PDFString; die zweite Abfrage liest ihn typisiert.
  }
  try {
    return object.lookupMaybe(name(key), PDFHexString)?.decodeText();
  } catch {
    return undefined;
  }
}

/** Erlaubt nur druckbare Web- und E-Mail-Links; andere Aktionen und aktive Inhalte sind nicht einbettbar. */
export function hatUnsichereBriefpapierAktion(document: PDFDocument): boolean {
  const pending: PDFObject[] = [document.catalog];
  pending.push(...document.context.enumerateIndirectObjects().map(([, object]) => object));
  const besucht = new Set<PDFObject>();

  while (pending.length > 0) {
    const reference = pending.pop();
    if (!reference) continue;
    const object = document.context.lookup(reference);
    if (!object || besucht.has(object)) continue;
    besucht.add(object);

    if (object instanceof PDFRawStream) {
      pending.push(object.dict);
      continue;
    }
    if (object instanceof PDFArray) {
      pending.push(...object.asArray());
      continue;
    }
    if (!(object instanceof PDFDict)) continue;

    if (GEFAEHRLICHE_SCHLUESSEL.some((key) => object.has(name(key)))) return true;

    const type = object.lookupMaybe(name("Type"), PDFName);
    if (type?.toString() === "/Action" && !sichereUriAktion(object)) return true;

    for (const [key, value] of object.entries()) {
      // /A ist bei Annotationen der Aktions-Eintrag, auch wenn ein Aktionswörterbuch
      // weder /Type /Action noch einen bekannten /S-Wert enthält. Andere PDF-Wörterbücher
      // verwenden /A auch für normale Grafik- und Farbraumeigenschaften.
      if (key.toString() === "/A" && (type?.toString() === "/Annot" || object.lookupMaybe(name("Subtype"), PDFName)?.toString() === "/Link")) {
        const action = document.context.lookup(value);
        if (!(action instanceof PDFDict) || !sichereUriAktion(action)) return true;
      }
      pending.push(value);
    }
  }
  return false;
}
