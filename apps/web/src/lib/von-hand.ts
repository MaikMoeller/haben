/*
 * Umsätze von Hand je Konto (#1867, #2914), ohne Serverfunktionen, damit Tests sie laden können: der Wortlaut (bei der Bank
 * steht der Umsatz auf dem Kontoauszug, beim Zahlungsdienstleister in dessen Kontoübersicht oder Abrechnung) und das Konto,
 * das „Zahlung von Hand eintragen“ vorwählt.
 */

export interface VonHandTexte {
  /** Beschriftung des Felds für die Fundstelle, im Dialog und beim Ändern */
  fundstelle: string;
  /** Hinweis am Feld im Dialog */
  fundstelleHinweis: string;
  /** Was der Beleg der Zahlung bleibt (GoBD, Rz. 131) */
  beleg: string;
}

export function vonHandTexte(purpose: string): VonHandTexte {
  if (purpose === "zahlungsdienstleister") {
    return {
      fundstelle: "Fundstelle in der Kontoübersicht des Anbieters",
      fundstelleHinweis: "Optional, etwa „Abrechnung 10/2027, Zeile 4“ oder die Kennung des Vorgangs; lässt sich nachtragen.",
      beleg: "Die Kontoübersicht oder Abrechnung des Anbieters bleibt der Beleg: Bewahre sie auf, als Export in dem Format, das der Anbieter liefert.",
    };
  }
  return {
    fundstelle: "Fundstelle auf dem Kontoauszug",
    fundstelleHinweis: "Optional, etwa „Auszug 3/2027, Blatt 2, Position 5“; lässt sich nachtragen.",
    beleg: "Der Kontoauszug bleibt der Beleg: Bewahre ihn auf, einen elektronischen im Format, in dem die Bank ihn geschickt hat.",
  };
}

/**
 * Vorgewähltes Konto für „Zahlung von Hand eintragen“ an Rechnung oder Beleg: das gewählte, wenn es ein Bankkonto ist, sonst
 * das erste Bankkonto. Ohne Konto in der Adresse ist das gewählte nur das erste nach dem Namen, und eine Rechnung zahlt man
 * meist über die Bank; den Zahlungsdienstleister nur, wenn es kein Bankkonto für Umsätze von Hand gibt.
 */
export function vorgewaehltesKonto(konten: readonly { id: string; purpose: string }[], gewaehlt: string | null): string | undefined {
  const bank = konten.filter((k) => k.purpose !== "zahlungsdienstleister");
  return (bank.find((k) => k.id === gewaehlt) ?? bank[0] ?? konten.find((k) => k.id === gewaehlt) ?? konten[0])?.id;
}
