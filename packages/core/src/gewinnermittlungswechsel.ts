import type { Cents } from "./money.ts";

export interface Uebergangskorrektur {
  bezeichnung: string;
  betrag: Cents;
  /** Bisherige EÜR-Behandlung und Grund der Zu- bzw. Abrechnung. */
  begruendung: string;
}

/** Anlage zu R 4.6 EStR: Korrekturen sind außerbilanziell, kein Bestandteil des Eröffnungskapitals. */
export function uebergangsgewinn(korrekturen: readonly Pick<Uebergangskorrektur, "betrag">[]): Cents {
  return korrekturen.reduce((summe, position) => summe + position.betrag, 0);
}
