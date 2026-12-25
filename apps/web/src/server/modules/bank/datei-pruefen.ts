import { MAX_DOCUMENT_SIZE } from "../../grenzen.ts";
import { sha256Of, sniff } from "../../storage.ts";
import { BankError } from "./bank-error.ts";

export type BankDatei = { bytes: Uint8Array; filename: string };

const ERLAUBT = new Set(["pdf", "jpeg", "png"]);

/** Hochgeladener Kontoauszug oder Beleg einer Kassenzeile: PDF oder Bild, am Inhalt erkannt; der Name ohne Pfad und Steuerzeichen */
export function dateiPruefen(file: BankDatei, art: "Kontoauszug" | "Beleg"): { sha256: string; mimeType: string; filename: string } {
  if (file.bytes.byteLength === 0) throw new BankError(`${file.filename}: Die Datei ist leer.`);
  if (file.bytes.byteLength > MAX_DOCUMENT_SIZE) throw new BankError(`${file.filename}: größer als 20 MB.`);
  const typ = sniff(file.bytes);
  if (!typ || !ERLAUBT.has(typ.kind)) throw new BankError(`${file.filename}: Als ${art} sind PDF, JPEG und PNG erlaubt.`);
  const name = (file.filename.split(/[\\/]/).pop() ?? "").replace(/\p{Cc}/gu, "").trim();
  return { sha256: sha256Of(file.bytes), mimeType: typ.mimeType, filename: name.slice(-200) || art };
}
