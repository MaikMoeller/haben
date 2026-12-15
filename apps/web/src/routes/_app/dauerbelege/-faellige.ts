import { faelligeTermine, type DauerbelegStatus, type DauerbelegTermine } from "@haben/core";
import { formatDate } from "../../../lib/format.ts";

/** Eine Vorlage, wie die Liste sie liefert: ob sie läuft und wann ihr nächster Termin ist */
export type FaelligeVorlage = DauerbelegTermine & { status: DauerbelegStatus };

/** Was der Lauf jetzt anlegt (#3094): Zahl der Belege, betroffene Vorlagen, erster und letzter Termin */
export type FaelligeUebersicht = {
  belege: number;
  vorlagen: number;
  erster: string | null;
  letzter: string | null;
};

/**
 * Übersicht über die Belege, die ein Lauf jetzt anlegt (#3094): je fälligem Termin einer, die verpassten
 * eingeschlossen. Gebildet mit `faelligeTermine` aus @haben/core, derselben Quelle, aus der der Lauf die Termine
 * bildet.
 */
export function faelligeUebersicht(vorlagen: readonly FaelligeVorlage[], heute: string): FaelligeUebersicht {
  const termine = vorlagen
    .filter((vorlage) => vorlage.status === "aktiv")
    .map((vorlage) => faelligeTermine(vorlage, heute))
    .filter((liste) => liste.length > 0);
  const alle = termine.flat().sort();
  return {
    belege: alle.length,
    vorlagen: termine.length,
    erster: alle[0] ?? null,
    letzter: alle.at(-1) ?? null,
  };
}

/** Zahl der Belege, die ein Lauf jetzt anlegt (#3094); bei 0 legt er nichts an */
export function faelligeBelege(vorlagen: readonly FaelligeVorlage[], heute: string): number {
  return faelligeUebersicht(vorlagen, heute).belege;
}

/** Beschriftung des Knopfs „fällige jetzt anlegen“: „1 fälligen Beleg jetzt anlegen“ / „13 fällige Belege jetzt anlegen“ */
export function knopfText(anzahl: number): string {
  return anzahl === 1 ? "1 fälligen Beleg jetzt anlegen" : `${anzahl} fällige Belege jetzt anlegen`;
}

export type RueckfrageAngaben = {
  titel: string;
  aktion: string;
  facts: readonly { label: string; value: string }[];
  text: string;
};

/**
 * Inhalt der Rückfrage vor dem Lauf (#3094, DESIGN.md › Rückfragen): als Frage der Titel, darunter Zahl der Belege,
 * betroffene Vorlagen, erster und letzter Termin. Erst die Aktion startet den Lauf; „Abbrechen“ legt nichts an.
 */
export function rueckfrageAngaben(uebersicht: FaelligeUebersicht): RueckfrageAngaben | null {
  if (uebersicht.belege === 0 || !uebersicht.erster || !uebersicht.letzter) return null;
  const einzahl = uebersicht.belege === 1;
  const belege = einzahl ? "1 Beleg" : `${uebersicht.belege} Belege`;
  const vorlagen = uebersicht.vorlagen === 1 ? "1 Vorlage" : `${uebersicht.vorlagen} Vorlagen`;
  return {
    titel: `${knopfText(uebersicht.belege)}?`,
    aktion: einzahl ? "Beleg anlegen" : "Belege anlegen",
    facts: [
      { label: "Belege", value: String(uebersicht.belege) },
      { label: "Betroffene Vorlagen", value: String(uebersicht.vorlagen) },
      { label: "Erster Termin", value: formatDate(uebersicht.erster) },
      { label: "Letzter Termin", value: formatDate(uebersicht.letzter) },
    ],
    text: `Haben legt ${belege} aus ${vorlagen} mit ${einzahl ? "seinem" : "ihrem"} Datum als „Zu prüfen“ an. Gebucht wird erst, wenn du ${einzahl ? "den Beleg" : "die Belege"} prüfst. „Abbrechen“ legt nichts an.`,
  };
}
