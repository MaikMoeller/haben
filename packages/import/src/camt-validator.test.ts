import { expect, it } from "vitest";
import { parseCamt053 } from "./camt.ts";
import { StatementParseError } from "./errors.ts";

/**
 * Hochgeladene CAMT-Dateien prüft XMLValidator von fast-xml-parser (camt.ts, parseXml). Bis 5.12.0 sucht er bei einer
 * langen Folge von Leerzeichen vor einem „=“ in einem Tag quadratisch: 100 000 Leerzeichen brauchten über 10 s, eine
 * Datei mit 5 MB hielte den Server für Stunden fest. 5.12.1 sucht linear (Release Notes von lib-fints 1.7.0, „security:
 * update fast-xml-parser to 5.12.1“).
 */
it("lehnt eine CAMT-Datei mit 100 000 Leerzeichen vor einem „=“ in einem Tag in unter einer Sekunde ab", () => {
  const xml = `<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><a${" ".repeat(100_000)}=></a></Document>`;
  const start = performance.now();

  expect(() => parseCamt053(xml)).toThrow(StatementParseError);
  expect(performance.now() - start).toBeLessThan(1000);
}, 120_000);
