import { kontoart } from "./ledger.ts";
import { LOHN_KONTEN } from "./lohn-buchung.ts";
import { istOffenerPostenKonto } from "./personenkonten.ts";
import { ACCOUNTS, type Kontenrahmen } from "./posting.ts";
import { istDatevSteuerkonto, ustVerrechnungskonten } from "./ust-verrechnung.ts";

/**
 * Konten, aus denen die DATEV-Formel den Gewinn der EÜR rechnet (#542, Schritt 5c; DATEV-Hilfe-Center, Dok.-Nr. 1036819,
 * 1029628, 1036906): Erfolgskonten, Umsatz- und Vorsteuer samt „nicht fällig“ (alle Steuerkonten des DATEV-Kontenrahmens,
 * istDatevSteuerkonto), Umsatzsteuer an das Finanzamt, Forderungen,
 * Verbindlichkeiten und die Verbindlichkeiten der Lohnabrechnung. Der Gewinn ist der negative Saldo dieser Konten im
 * Jahr: Erlöse und Aufwand nach Rechnungs- bzw. Belegdatum, korrigiert um die Veränderung von Forderungen und
 * Verbindlichkeiten, also nach Zahlung. Bank, Kasse, Privat, Anlagen und Darlehen gehören nicht dazu. Debitoren und
 * Kreditoren aus einem Belegimport (#2777) zählen wie Forderungen und Verbindlichkeiten.
 */
export function datevFormelKonto(kontenrahmen: Kontenrahmen, account: string): boolean {
  if (kontoart(kontenrahmen, account) !== "bestand" || istOffenerPostenKonto(kontenrahmen, account)) return true;
  const a = ACCOUNTS[kontenrahmen];
  // Die Zwischenkonten (noch nicht abziehbare Vorsteuer, geparkte Steuer nach § 13b) zählt erst die Gegenprobe in
  // euer-formel.ts (#930, #2181), alle übrigen Steuerkonten des DATEV-Kontenrahmens zählen hier
  if (account === a.vorsteuerNochNichtAbziehbar || account === a.ustRcNochNichtEntstanden) return false;
  if (istDatevSteuerkonto(kontenrahmen, account)) return true;
  const lohn = LOHN_KONTEN[kontenrahmen];
  return [...ustVerrechnungskonten(kontenrahmen), lohn.verbLohn, lohn.verbLohnsteuer, lohn.verbSv].includes(account as never);
}
