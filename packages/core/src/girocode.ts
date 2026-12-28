import { type Cents, parseEuro } from "./money.ts";
import { compactIban, isEwrIban, isValidBic, isValidIban } from "./sepa-text.ts";

/**
 * Inhalt eines GiroCodes (EPC-QR-Code, EPC069-12 Version 002): Banking-Apps lesen daraus Empfänger,
 * IBAN, Betrag und Verwendungszweck einer SEPA-Überweisung. Die BIC ist in Version 002 optional.
 */
export interface GirocodeInput {
  name: string;
  iban: string;
  bic?: string;
  amount: Cents;
  /** Unstrukturierter Verwendungszweck, höchstens 140 Zeichen */
  text: string;
}

const MAX_BYTES = 331;

/** Text für den QR-Code oder null, wenn eine Angabe nicht passt (dann entfällt der Code) */
export function girocodePayload(input: GirocodeInput): string | null {
  const iban = compactIban(input.iban);
  const bic = input.bic?.replace(/\s+/g, "").toUpperCase() ?? "";
  const name = input.name.trim().replace(/\s+/g, " ");
  const text = input.text.trim().replace(/\s+/g, " ");
  // Ein Tippfehler in der IBAN soll nicht auf jeder Rechnung landen
  if (!isValidIban(iban)) return null;
  if (bic && !/^[A-Z0-9]{8}([A-Z0-9]{3})?$/.test(bic)) return null;
  if (!name || name.length > 70 || text.length > 140) return null;
  if (!Number.isInteger(input.amount) || input.amount < 1 || input.amount > 99_999_999_999) return null;
  const amount = `EUR${Math.floor(input.amount / 100)}.${String(input.amount % 100).padStart(2, "0")}`;
  // Leerzeilen für Zweck und strukturierte Referenz; danach der freie Verwendungszweck
  const payload = ["BCD", "002", "1", "SCT", bic, name, iban, amount, "", "", text].join("\n");
  return new TextEncoder().encode(payload).length <= MAX_BYTES ? payload : null;
}

/** Nur Vorschläge am Beleg. Die Bankverbindung für die Zahlung bestimmt weiterhin der Kontakt. */
export interface GelesenerGirocode {
  name: string;
  iban: string;
  amount: Cents | null;
  text: string;
}

const ZEICHENSAETZE = ["utf-8", "iso-8859-1", "iso-8859-2", "iso-8859-4", "iso-8859-5", "iso-8859-7", "iso-8859-10", "iso-8859-15"];

/**
 * EPC069-12 v3.1, Abschnitte 2.1 und 2.2, Seiten 3–4. Die Zeichensatznummer steht im ASCII-Kopf.
 * https://www.europeanpaymentscouncil.eu/document-library/guidance-documents/quick-response-code-guidelines-enable-data-capture-initiation
 */
export function leseGirocode(bytes: Uint8Array): GelesenerGirocode | null {
  if (bytes.length > MAX_BYTES) return null;
  const kopf = /^BCD\r?\n00([12])\r?\n([1-8])\r?\nSCT\r?\n/.exec(String.fromCharCode(...bytes.slice(0, 20)));
  if (!kopf) return null;
  try {
    const decoder = new TextDecoder(ZEICHENSAETZE[Number(kopf[2]) - 1], { fatal: true });
    const zeilen = decoder.decode(bytes).split(/\r?\n/);
    if (zeilen.length < 7 || zeilen.length > 12 || zeilen.some((z) => /[\p{Cc}\p{Bidi_Control}]/u.test(z))) return null;
    const [, , , , bic, name, iban, betrag = "", zweck = "", referenz = "", text = "", info = ""] = zeilen;
    // 2.2 endet am letzten befüllten Feld. Ausnahme für bereits ausgestellte Haben-Codes:
    // girocodePayload schreibt bei leerem Verwendungszweck die drei leeren Felder hinter dem Betrag.
    const ohneZweck = kopf[1] === "2" && kopf[2] === "1" && zeilen.length === 11 && betrag && !zweck && !referenz;
    if (!zeilen.at(-1) && !ohneZweck) return null;
    if (!name?.trim() || [...name].length > 70 || !iban || !/^[A-Z0-9]+$/.test(iban) || !isValidIban(iban)) return null;
    if (bic ? !/^[A-Z0-9]+$/.test(bic) || !isValidBic(bic) : kopf[1] === "1" || !isEwrIban(iban)) return null;
    if (zweck.length > 4 || [...referenz].length > 35 || [...text].length > 140 || [...info].length > 70 || (referenz && text)) return null;
    const amount = /^EUR\d{1,9}(?:\.\d{1,2})?$/.test(betrag) ? parseEuro(betrag.slice(3)) : null;
    if (betrag && (amount === null || amount < 1)) return null;
    return { name: name.trim(), iban, amount, text: (referenz || text).trim() };
  } catch {
    // Fremder oder beschädigter QR-Code, etwa ungültige UTF-8-Bytes
    return null;
  }
}
