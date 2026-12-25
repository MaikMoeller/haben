/*
 * Firmen wechseln (#504): Jede Firma ist eine eigene Instanz von Haben mit eigener Adresse. HABEN_FIRMEN nennt sie,
 * damit die Navigation zwischen ihnen verlinkt. Haben kennt dabei nur Namen, Adressen, Gruppen und Farben, keine Daten der
 * anderen. Ohne Serverbezug: env.ts prüft die Angabe beim Start, der SSO-Callback merkt sich die Firmen aus den eigenen
 * Gruppen (#3918), getAuthState gibt dem Inhaber die anderen Firmen. Die Regeln für die Einträge stehen in @haben/core,
 * weil das Firmenportal (apps/firmenportal) dieselben prüft.
 */
import { firmenInGruppen, parseFirmen, ssoEinstieg } from "@haben/core";
import type { Rolle } from "./rollen.ts";

export { parseFirmen } from "@haben/core";

/** Eine andere Firma in der Navigation, ohne ihre Gruppe */
export interface AndereFirma {
  name: string;
  /** Ziel des Links; mit Gruppe der Einstieg, der die Anmeldung per SSO dort von selbst startet */
  url: string;
  /** #RRGGBB für die Kachel vor dem Namen */
  farbe?: string;
}

/**
 * Die Adressen der Firmen aus HABEN_FIRMEN, in deren Gruppe die angemeldete Person ist (#3918). Nur sie kommen an die
 * Sitzung: weder die übrigen Firmen noch die Namen von Gruppen.
 */
export function firmenAusGruppen(text: string | undefined, gruppen: readonly string[]): string[] {
  const ergebnis = parseFirmen(text ?? "");
  return "fehler" in ergebnis ? [] : firmenInGruppen(gruppen, ergebnis.firmen).map((firma) => firma.url);
}

/**
 * Die Firmen, zu denen eine Sitzung wechseln kann: alle außer der eigenen, die Haben an der eigenen Adresse
 * (BETTER_AUTH_URL) erkennt, von denen mit Gruppe nur die in `freigegeben` (firmenAusGruppen, beim Anmelden bestimmt).
 * Nur für den Inhaber: Die übrigen Rollen können in jeder Instanz einen eigenen Zugang haben oder keinen und erfahren
 * nicht, welche anderen Firmen es gibt.
 */
export function andereFirmen(text: string | undefined, eigeneAdresse: string, rolle: Rolle, freigegeben: readonly string[] = []): AndereFirma[] {
  const ergebnis = parseFirmen(text ?? "");
  if (rolle !== "inhaber" || "fehler" in ergebnis || !URL.canParse(eigeneAdresse)) return [];
  const eigene = new URL(eigeneAdresse).origin;
  return ergebnis.firmen
    .filter((firma) => firma.url !== eigene && (firma.gruppe === undefined || freigegeben.includes(firma.url)))
    .map(({ name, url, gruppe, farbe }) => ({ name, url: gruppe === undefined ? url : ssoEinstieg(url), ...(farbe ? { farbe } : {}) }));
}
