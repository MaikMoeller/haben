import type { Cents } from "@haben/core";

/* Offene Zeiten aus einem Umzug (FastBill, MOCO) in der Form, in der Haben sie als Zeiteinträge anlegt. */

export interface ImportedTime {
  /** Kennung der Zeit im alten Programm (externalId) */
  timeId: string;
  /** Kennung des Kunden im alten Programm */
  customerId: string | null;
  workedOn: string;
  minutes: number;
  /** null = wie die erfasste Dauer */
  billableMinutes: number | null;
  nonBillable: boolean;
  description: string;
  project: string;
  /** Netto in Cent; undefined = der Satz des Kunden in Haben */
  hourlyRateCents: Cents | undefined;
}

export type ImportedTimeResult = { ok: true; time: ImportedTime } | { ok: false; timeId: string; customerId: string | null; reason: string };

/** Haben nimmt höchstens 24 Stunden je Zeiteintrag */
export const MAX_TIME_MINUTES = 24 * 60;

/** Ein Tag, den es gibt (wie isRealDate bei den Zeiteinträgen): sonst lehnte Haben die Zeit erst beim Anlegen ab */
export const isRealDate = (v: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  // Kein Buchungsjahr: Prüfung eines gültigen Datums
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v && d.getUTCFullYear() >= 1900;
};
