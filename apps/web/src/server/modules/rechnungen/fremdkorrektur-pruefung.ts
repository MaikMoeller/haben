import { formatEuro, rundungsProblem } from "@haben/core";
import { formatDate } from "../../../lib/format.ts";
import type { IncomingInvoice } from "@haben/dokumente";
import { isCancellation } from "./fremdstorno-pruefung.ts";

/*
 * Prüfung der E-Rechnung eines Stornos oder einer Rechnungskorrektur aus dem Fremdsystem zu einer Rechnung vor dem Start
 * in Haben (#2911), ohne Datenbank. Die Rechnung steht in den alten Büchern; Haben bucht nur die Minderung je Steuersatz,
 * voll oder teilweise. Bezug ist die vorausgegangene Rechnung BG-3 (BT-25 Nummer, BT-26 Datum) nach EN 16931.
 */

const SAETZE = new Set([0, 700, 1900]);

/** Steuerkategorien (UNCL 5305), die Haben hier übernimmt: S und Z regulär, E nur als Kleinunternehmer (§ 19 UStG) */
const KATEGORIEN = { regulaer: new Set(["S", "Z"]), kleinunternehmer: new Set(["E"]) } as const;

export type KorrekturBehandlung = keyof typeof KATEGORIEN;

/** Die Rechnung, auf die sich die Korrektur bezieht, mit Datum; sonst null */
export function rechnungDerKorrektur(xml: IncomingInvoice): { number: string; issueDate: string } | null {
  const refs = xml.precedingInvoices ?? [];
  const ref = refs[0];
  return refs.length === 1 && ref?.issueDate ? { number: ref.number, issueDate: ref.issueDate } : null;
}

/** Die Behandlung nach den Steuerkategorien der E-Rechnung, null bei einer, die Haben hier nicht übernimmt */
export function behandlungDerKorrektur(xml: IncomingInvoice): KorrekturBehandlung | null {
  for (const behandlung of ["regulaer", "kleinunternehmer"] as const)
    if (xml.taxes.length > 0 && xml.taxes.every((t) => KATEGORIEN[behandlung].has(t.category))) return behandlung;
  return null;
}

/**
 * Was gegen die Übernahme spricht, oder null. `start` ist der erste Tag in Haben (null: noch keiner), `input` die bestätigten
 * Angaben; ohne sie prüft der Vorschlag beim Einlesen nur die Datei.
 */
export function korrekturVorStartProblem(xml: IncomingInvoice, start: string | null, input?: { number: string; issueDate: string }): string | null {
  if (!isCancellation(xml)) return "Die E-Rechnung ist weder Gutschrift noch Korrektur mit negativem Betrag.";
  if (xml.currency !== "EUR") return `Die E-Rechnung lautet auf ${xml.currency}; Haben übernimmt hier nur Euro.`;
  if (input && xml.number !== input.number) return `Die E-Rechnung trägt die Nummer ${xml.number} statt ${input.number}.`;
  if (input && xml.issueDate !== input.issueDate) return `Die E-Rechnung trägt das Datum ${formatDate(xml.issueDate)} statt ${formatDate(input.issueDate)}.`;
  const refs = xml.precedingInvoices ?? [];
  if (refs.length === 0) return "Die E-Rechnung nennt keine Rechnung (BT-25).";
  if (refs.length > 1) return "Die E-Rechnung nennt mehrere Rechnungen (BT-25); Haben übernimmt hier nur eine Korrektur zu genau einer Rechnung.";
  const rechnung = rechnungDerKorrektur(xml);
  if (!rechnung) return `Die E-Rechnung nennt kein Datum der Rechnung ${refs[0]!.number} (BT-26).`;
  if (!start) return "In Haben ist noch nichts gebucht; der Start in Haben steht noch nicht fest.";
  if (rechnung.issueDate >= start)
    return `Die Rechnung ${rechnung.number} vom ${formatDate(rechnung.issueDate)} liegt nicht vor dem Start in Haben (${formatDate(start)}); übernimm zuerst die Rechnung.`;
  if (xml.issueDate < start)
    return `Die Korrektur vom ${formatDate(xml.issueDate)} liegt vor dem Start in Haben (${formatDate(start)}) und gehört in die alten Bücher.`;
  if (xml.issueDate < rechnung.issueDate) return `Die Korrektur ist älter als die Rechnung ${rechnung.number}.`;
  if (xml.taxes.some((t) => !SAETZE.has(t.rate))) return "Haben kennt hier nur die Steuersätze 0 %, 7 % und 19 %.";
  const satzProblem = kategorieUndSatz(xml);
  if (satzProblem) return satzProblem;
  if (xml.taxes.some((t) => t.base > 0 || t.tax > 0) || xml.gross >= 0)
    return "Die E-Rechnung erhöht einen Betrag; Haben übernimmt hier nur Minderungen. Eine Nachberechnung ist eine neue Rechnung.";
  if (xml.taxes.every((t) => t.base === 0 && t.tax === 0)) return "Die E-Rechnung nennt keine Beträge je Steuersatz (BG-23).";
  const zuViel = rundungsProblem(xml.rounding);
  if (zuViel) return `Die E-Rechnung passt nicht: ${zuViel}.`;
  const summe = xml.taxes.reduce((n, t) => n + t.base + t.tax, 0);
  if (summe !== xml.gross)
    return `Die Summe der Steuersätze (${formatEuro(summe)}) passt nicht zum Gesamtbetrag (${formatEuro(xml.gross)}, BT-112) der E-Rechnung.`;
  if (!behandlungDerKorrektur(xml))
    return `Steuerkategorie ${[...new Set(xml.taxes.map((t) => t.category))].join(", ")}: Haben übernimmt hier nur regulär besteuerte Umsätze (S, Z) und solche nach § 19 UStG (E).`;
  return null;
}

/**
 * Kategorie und Satz gehören zusammen (EN 16931, BR-S-5, BR-Z-5, BR-E-5; Steuer 0 bei Z und E: BR-Z-9, BR-E-9). Sonst
 * bucht Haben etwa eine Minderung mit 19 % Steuer als Kleinunternehmer.
 */
function kategorieUndSatz(xml: IncomingInvoice): string | null {
  for (const t of xml.taxes) {
    const satz = `${t.rate / 100} %`;
    if (t.category === "S" && t.rate === 0) return "Steuerkategorie S mit 0 %: Regulär besteuerte Umsätze brauchen einen Steuersatz (EN 16931, BR-S-5).";
    if ((t.category === "E" || t.category === "Z") && t.rate !== 0)
      return `Steuerkategorie ${t.category} mit ${satz}: Sie verlangt 0 % (EN 16931, BR-${t.category}-5).`;
    if ((t.category === "E" || t.category === "Z") && t.tax !== 0)
      return `Steuerkategorie ${t.category} mit 0 % und Steuer ${formatEuro(t.tax)}: Sie verlangt eine Steuer von 0 (EN 16931, BR-${t.category}-9).`;
  }
  return null;
}
