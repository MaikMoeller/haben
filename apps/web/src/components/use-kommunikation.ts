import { type KommunikationEintrag, kontaktwege } from "@haben/core";
import { useState } from "react";
import type { ContactInput } from "../server/modules/stammdaten/index.ts";

/** Kontaktwege mit Inhalt als Text, zum Vergleichen mit dem Stand beim Öffnen; leere Zeilen zählen noch nicht als Änderung */
function kommunikationStand(liste: readonly KommunikationEintrag[]): string {
  return JSON.stringify(liste.filter((e) => e.wert.trim() !== "").map(({ art, zweck, wert }) => [art, zweck, wert.trim()]));
}

/**
 * Kontaktwege (#912): beim Bearbeiten die gespeicherte Liste, beim Anlegen aus den Vorgaben; Vergleich ohne leere Zeilen, damit
 * Zurückleeren nicht als Änderung zählt
 */
export function useKommunikation(initial: ContactInput, onGeaendert: (geaendert: boolean) => void) {
  const [kommunikation, setKommunikation] = useState<KommunikationEintrag[]>(() => kontaktwege(initial));
  const [ausgangsstand] = useState(() => kommunikationStand(kommunikation));
  const aendern = (liste: KommunikationEintrag[]) => {
    setKommunikation(liste);
    onGeaendert(kommunikationStand(liste) !== ausgangsstand);
  };
  return [kommunikation, aendern] as const;
}
