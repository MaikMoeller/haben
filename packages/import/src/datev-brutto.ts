import { ACCOUNTS, ertragNummern, taxIncluded } from "@haben/core";
import type { DatevExportEntry, DatevExportHeader, DatevExportLine } from "./datev-export.ts";

/*
 * Sonstige betriebliche Erträge (SKR03 8603, SKR04 4830, #2347) sind kein Automatikkonto. Damit DATEV die Bemessungsgrundlage
 * in Kz 81 bzw. 86 führt, gehen Ertrag und Steuer als eine Bruttozeile mit Steuerschlüssel 3 (19 %) bzw. 2 (7 %) in den
 * Stapel; DATEV bucht daraus selbst Netto und Steuer. Ebenso ein eigenes Konto darunter (#1281).
 * https://apps.datev.de/help-center/documents/0907055
 */
const SCHLUESSEL = [
  { rate: 1900, key: "3" },
  { rate: 700, key: "2" },
] as const;

export type BruttoZeile = DatevExportLine & { buKey?: string };

/**
 * Fasst die Zeilen nur zusammen, wenn die Buchung als sonstiger betrieblicher Ertrag markiert ist und DATEV aus dem
 * Bruttobetrag centgenau die Steuer des Journals errechnet; sonst bleiben die Zeilen, wie sie sind.
 */
export function bruttoZeilen(entry: DatevExportEntry, kontenrahmen: DatevExportHeader["kontenrahmen"]): BruttoZeile[] {
  if (!entry.sonstigerErtrag) return entry.lines;
  const accounts = ACCOUNTS[kontenrahmen];
  const ertragskonten = new Set([accounts.sonstigeErtraege, ...ertragNummern(kontenrahmen, "sonstigeErtraege")]);
  const ertraege = entry.lines.filter((l) => ertragskonten.has(l.account));
  for (const { rate, key } of SCHLUESSEL) {
    const steuern = entry.lines.filter((l) => l.account === accounts.ust[rate]);
    const [ertrag] = ertraege;
    const [steuer] = steuern;
    if (ertraege.length !== 1 || steuern.length !== 1 || !ertrag || !steuer) continue;
    const debit = ertrag.debit + steuer.debit;
    const credit = ertrag.credit + steuer.credit;
    if (debit !== 0 && credit !== 0) continue;
    if (steuer.debit + steuer.credit !== taxIncluded(debit + credit, rate)) continue;
    return [...entry.lines.filter((l) => l !== ertrag && l !== steuer), { ...ertrag, debit, credit, buKey: key }];
  }
  return entry.lines;
}
