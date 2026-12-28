import { compactIban, isValidIban } from "@haben/core";
import { searchOptions } from "./combobox.ts";

/**
 * Öffentlich nachgeschlagene Einzelangaben für FinTS mit PIN/TAN, Stand 28.12.2026 (#4153).
 * Neue oder geänderte Ziele mit Beleg für BLZ und vollständigen Pfad prüfen. Keine fremden Bankenlisten importieren.
 * Die BLZ für den Zugang kann von der des Kontos abweichen (1822direkt, FYRST).
 */
export const FINTS_BANKEN = [
  // https://www.1822direkt.de/fileadmin/Home/Dokumente/PDF/Service/Einrichtung_PIN_TAN_in_HBCI.pdf (S. 1–2)
  // https://www.1822direkt.de/service/iban-und-bic/bankleitzahl/
  { name: "1822direkt", blz: "50050222", kontoBlz: "50050201", url: "https://fints.1822direkt.com/fints/hbci" },
  // https://www.dkb.de/geschaeftskunden/electronic-banking
  { name: "DKB (Deutsche Kreditbank)", blz: "12030000", url: "https://fints.dkb.de/fints" },
  // https://atruvia.scene7.com/is/content/atruvia/Zugangsdaten%20f%C3%BCr%20Zahlungsverkehrsprogrammepdf
  { name: "Flessabank", blz: "79330111", url: "https://fints2.atruvia.de/cgi-bin/hbciservlet" },
  // https://www.frankfurter-sparkasse.de/de/home/toolbar/impressum.html
  // https://www.datev-community.de/t5/Betriebliches-Rechnungswesen/Zahlungsverkehr-und-1822direkt-Frankfurter-Sparkasse/m-p/58874/highlight/true
  { name: "Frankfurter Sparkasse", blz: "50050201", url: "https://banking-hs6.s-fints-pt-hs.de/fints30" },
  // https://www.gls.de/konten-karten/zahlungsverkehr/sepa-zahlungsverkehr/daten-zum-onlinebanking/
  { name: "GLS Bank", blz: "43060967", url: "https://fints1.atruvia.de/cgi-bin/hbciservlet" },
  // https://www.ing.de/ueber-uns/unternehmen/impressum/ und https://www.ing.de/hilfe/log-in/fints/
  { name: "ING", blz: "50010517", url: "https://fints.ing.de/fints/" },
  // https://www.nibc.de/hilfe-services/fragen-und-antworten/homebanking/
  { name: "NIBC", blz: "51210700", url: "https://fints2.atruvia.de/cgi-bin/hbciservlet" },
  // https://github.com/Speicherstadt/haben/issues/2502#issuecomment-7413285527
  { name: "Postbank (auch FYRST)", blz: "10010010", url: "https://hbci.postbank.de/banking/hbci.do" },
  // https://www.targobank.de/de/service/zahlungsverkehr/index.html
  // https://github.com/Speicherstadt/haben/issues/4153 und https://homebanking-hilfe.de/forum/topic.php?t=27009
  { name: "TARGOBANK", blz: "30020900", url: "https://fints.targobank.de/travicretail_fints30pintanbroker/FinTs30PinTanHttpGate" },
];

// Bei Ziffern in BLZ-Reihenfolge suchen, damit bei 5005020 → 50050201 der aktive Treffer gleich bleibt.
const NACH_BLZ = FINTS_BANKEN.toSorted((a, b) => a.blz.localeCompare(b.blz));

/** Bei einer gemeinsamen BLZ zuerst den direkten Zugang, danach die mit abweichender FinTS-BLZ. */
function nachBlz(blz: string) {
  const hits = [...FINTS_BANKEN.filter((bank) => bank.blz === blz), ...FINTS_BANKEN.filter((bank) => bank.kontoBlz === blz)];
  return { hits, total: hits.length };
}

/** Deutsche IBAN, Stellen 5–12 laut Bundesbank.
 * https://www.bundesbank.de/de/aufgaben/unbarer-zahlungsverkehr/serviceangebot/sepa/inhalte/inhalte-642840?index=1 */
export function sucheFintsBank(eingabe: string) {
  const kompakt = compactIban(eingabe);
  if (/^DE\d/.test(kompakt)) {
    if (!/^DE\d{20}$/.test(kompakt) || !isValidIban(kompakt)) return { hits: [], total: 0 };
    return nachBlz(kompakt.slice(4, 12));
  }
  if (/^\d{8}$/.test(kompakt)) return nachBlz(kompakt);
  const ziffern = /^\d+$/.test(kompakt);
  return searchOptions(ziffern ? NACH_BLZ : FINTS_BANKEN, ziffern ? kompakt : eingabe, (bank) => [bank.name, bank.blz, bank.kontoBlz]);
}
