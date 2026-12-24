import type { Ausfuehren } from "./ausfuehren.ts";

/** Alles, was die Befehle von außen brauchen; die Tests setzen Nachbauten ein */
export interface Kontext {
  /** Ablage der Instanzen, absolut */
  basis: string;
  /** deploy/ im Checkout: compose.yml und compose.env.example als Vorlagen */
  vorlagen: string;
  ausfuehren: Ausfuehren;
  /** Umgebung der Shell; an docker geht davon nur die Positivliste aus ausfuehren.ts */
  shell: Record<string, string | undefined>;
  /** HTTP-Status einer Adresse ohne Weiterleitungen, null wenn sie nicht antwortet */
  abrufen: (url: string) => Promise<number | null>;
  /** Antwort einer Adresse als JSON, null wenn sie nicht antwortet oder kein JSON liefert (GitHub releases/latest) */
  abrufenJson: (url: string) => Promise<unknown>;
  schlafen: (ms: number) => Promise<void>;
  /** Wartezeit auf eine gesunde App und Abstand der Prüfungen, in Sekunden */
  warten: number;
  takt: number;
  /** Bei --json geht nur dieses Ergebnis auf stdout, alle Meldungen auf stderr. */
  json?: (wert: Record<string, unknown>) => void;
  /** Eine Meldung für Menschen */
  aus: (zeile: string) => void;
  /** Eine Zeile auf die Fehlerausgabe, etwa eine Warnung, die auch mit > /dev/null aus cron ankommen soll */
  fehler: (zeile: string) => void;
}

/** Bricht den Befehl mit einer Meldung ab; der Einstieg schreibt sie als „Fehler: …“ und endet mit Exit-Code 1 */
export function abbrechen(meldung: string): never {
  throw Object.assign(new Error(meldung), { name: "Abbruch" });
}
