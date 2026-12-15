import { type Betreiber, betreiberLinks } from "./betreiber.ts";

export type EricHinweis = { art: "betreiber"; text: string; supportUrl: string | null } | { art: "selbst"; text: string };

/**
 * Hinweis der ERiC-Karte (Einstellungen › ELSTER) für ERiC über ERIC_HOME (#3205). Mit Betreiber-Namen verweist er auf den
 * Betreiber, ohne Variable und Pfad: Der Kunde kann an der Umgebung nichts ändern. Ohne Namen bleibt es beim Text für
 * Selbst-Hoster. Für heruntergeladenes oder fehlendes ERiC gibt es keinen Hinweis.
 */
export function ericHinweis(quelle: "env" | "download" | null, betreiber: Betreiber | null): EricHinweis | null {
  if (quelle !== "env") return null;
  if (betreiber?.name) {
    const support = betreiberLinks(betreiber).find((link) => link.text === "Support");
    return { art: "betreiber", text: `ERiC stellt ${betreiber.name} bereit und hält es aktuell.`, supportUrl: support?.url ?? null };
  }
  return {
    art: "selbst",
    text: "ERiC ist über ERIC_HOME eingebunden. Zum Aktualisieren das Paket dort austauschen oder ERIC_HOME entfernen und hier herunterladen.",
  };
}
