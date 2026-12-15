import type { Cents } from "@haben/core";

/*
 * Beträge der Auslesung in Cent (#1906, #1907): Das Modell liefert Dezimaltext mit Punkt, Haben rechnet in Cent. Eigene
 * Datei, weil `extraction-schema.ts` an der Zeilengrenze steht und die Abrechnungsregel (#3005) dieselben Zahlen liest.
 */

/** Höchstens 3 Mio. € je Betrag: auch drei Steuersätze mit Netto und Steuer passen in die int4-Spalten */
const MAX_CENTS = 300_000_000;

/** "1234.5" → 123450; null, wenn kein (plausibler) Betrag */
export function decimalToCents(value: string): Cents | null {
  const match = /^(-)?(\d+)(?:[.,](\d{1,2}))?$/.exec(value.trim().replace(/\s/g, ""));
  if (!match) return null;
  const cents = Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  if (cents > MAX_CENTS) return null;
  return match[1] ? -cents : cents;
}

/**
 * Wie decimalToCents, aber ab vier Nachkommastellen: kaufmännisch auf Cent gerundet (#1906). Modelle rechnen Zwischenwerte
 * aus und liefern dann etwa 42,1336 €, obwohl der Beleg 42,13 € druckt; verworfen wäre der Betrag verloren. Genau drei
 * Stellen bleiben null, weil „1.234“ auch ein Tausendertrennzeichen sein kann (#1907).
 */
export function decimalToCentsGerundet(value: string): { cents: Cents; gerundet: boolean } | null {
  const exakt = decimalToCents(value);
  if (exakt !== null) return { cents: exakt, gerundet: false };
  const match = /^(-)?(\d+)[.,](\d{4,})$/.exec(value.trim().replace(/\s/g, ""));
  if (!match) return null;
  const nachkomma = match[3] ?? "";
  const cents = Number(match[2]) * 100 + Number(nachkomma.slice(0, 2)) + (Number(nachkomma[2]) >= 5 ? 1 : 0);
  if (cents > MAX_CENTS) return null;
  return { cents: match[1] ? -cents : cents, gerundet: true };
}
