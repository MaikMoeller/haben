import { inCents, type BasisPoints, type Cents } from "@haben/core";
import { z } from "zod";

/*
 * Was die Auslesung (KI, GiroCode, ZUGFeRD, XRechnung) als Werte „laut Beleg“ gelesen hat (#1975): das Gesamt und die Steuer je Satz,
 * in Belegwährung. Haben hält sie in `documents.extraction` fest, damit das Formular ein Feld markiert, solange darin noch
 * der ausgelesene Wert steht, auch nach dem Speichern. Nur Zahlen, keine Rohdaten; eine neue Auslesung ersetzt sie.
 */

export const LAUT_BELEG = "lautBeleg";

export interface AusgelesenLautBeleg {
  gesamt: Cents | null;
  /** Steuer je Satz in Basispunkten */
  steuer: Record<number, Cents>;
  /** Belegzeilen gelesen: Ihre Beträge sind netto, das Formular zeigt die Positionen dann netto wie auf dem Beleg */
  zeilen: boolean;
}

/** Für `documents.extraction` aus den ausgelesenen Belegfeldern */
export function lautBelegAus(felder: {
  amounts: readonly { taxRate: BasisPoints; tax: Cents }[];
  statedGross?: Cents | null;
  gesamtGerechnet?: boolean;
  positionen?: readonly unknown[];
}): AusgelesenLautBeleg {
  return {
    // Ein gerechnetes Gesamt steht nicht auf dem Beleg, also nicht als „so ausgelesen“ markieren (#2805)
    gesamt: felder.gesamtGerechnet ? null : (felder.statedGross ?? null),
    steuer: Object.fromEntries(felder.amounts.map((a) => [a.taxRate, a.tax])),
    zeilen: (felder.positionen?.length ?? 0) > 0,
  };
}

/** So steht es in `documents.extraction`; die Sätze als Schlüssel sind Text, Unlesbares je Satz fällt weg */
const betrag = inCents(z.int());
const gespeichert = z.object({ gesamt: betrag.nullable(), steuer: z.record(z.string(), z.unknown()), zeilen: z.boolean().optional() });

/** Aus `documents.extraction` gelesen; null bei Belegen ohne Auslesung oder aus der Zeit davor */
export function lautBelegGelesen(extraction: Record<string, unknown> | null): AusgelesenLautBeleg | null {
  const gelesen = gespeichert.safeParse(extraction?.[LAUT_BELEG]);
  if (!gelesen.success) return null;
  const steuer = Object.entries(gelesen.data.steuer).flatMap(([satz, tax]) => {
    const wert = betrag.safeParse(tax);
    return /^\d+$/.test(satz) && wert.success ? [[Number(satz), wert.data] as const] : [];
  });
  return { gesamt: gelesen.data.gesamt, steuer: Object.fromEntries(steuer), zeilen: gelesen.data.zeilen === true };
}

/**
 * `documents.extraction` ohne die Steuer laut Beleg zu den verworfenen Sätzen: Hat die Auslesung einen Satz gelesen, den
 * keine Position hat („Satz falsch ausgelesen“), und wird er im Formular korrigiert oder entfernt, zeigt das Formular ihn
 * nach dem Speichern nicht wieder an. null, wenn sich nichts ändert.
 */
export function ohneVerworfeneSaetze(extraction: Record<string, unknown> | null, saetze: readonly BasisPoints[]): Record<string, unknown> | null {
  const gelesen = extraction?.[LAUT_BELEG];
  if (saetze.length === 0 || !gelesen || typeof gelesen !== "object" || !("steuer" in gelesen)) return null;
  const steuer = (gelesen as { steuer: unknown }).steuer;
  if (!steuer || typeof steuer !== "object") return null;
  const bleibt = Object.entries(steuer).filter(([satz]) => !saetze.includes(Number(satz)));
  if (bleibt.length === Object.keys(steuer).length) return null;
  return { ...extraction, [LAUT_BELEG]: { ...gelesen, steuer: Object.fromEntries(bleibt) } };
}
