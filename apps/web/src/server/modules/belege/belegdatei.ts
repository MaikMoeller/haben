import { MAX_DOCUMENT_SIZE, type FileProblem } from "../../grenzen.ts";
import { sniff } from "../../storage.ts";

export { MAX_DOCUMENT_SIZE };

/** Was gegen die Datei als Beleg spricht, oder null; dieselben Regeln für Upload, E-Mail und REST-API */
export function documentFileProblem(file: { bytes: Uint8Array; filename: string }): FileProblem | null {
  if (file.bytes.byteLength === 0) return { kind: "leer", message: `${file.filename}: Die Datei ist leer.` };
  if (file.bytes.byteLength > MAX_DOCUMENT_SIZE) return { kind: "zu_gross", message: `${file.filename}: größer als 20 MB.` };
  if (!sniff(file.bytes)) return { kind: "format", message: `${file.filename}: Erlaubt sind PDF, JPEG, PNG, WebP, HEIC und E-Rechnungs-XML.` };
  return null;
}
