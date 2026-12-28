import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { type Ende, neuLaden, type Steuerung } from "../lib/freigabe-ablauf.ts";
import type { Notice } from "../lib/use-action.ts";

/** Was gerade läuft und wie weit */
export type Fortschritt = { text: string; fertig: number; gesamt: number; haeltAn: boolean };

/**
 * Zeigt, wie weit ein Ablauf (freigabe-ablauf.ts) ist, und danach, wie er ausging. „Anhalten“ und das Verlassen der Seite
 * wirken nach dem laufenden Paket. `probe` ist der Aufruf, mit dem die Seite ihre Listen lädt (neuLaden).
 */
export function useArbeit(probe: () => Promise<unknown>) {
  const router = useRouter();
  const [fortschritt, setFortschritt] = useState<Fortschritt | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const angehalten = useRef(false);
  useEffect(() => {
    angehalten.current = false;
    return () => {
      angehalten.current = true;
    };
  }, []);

  /**
   * `danach` übernimmt das Ergebnis, sobald die neuen Listen dastehen; bis dahin bleiben alle Knöpfe gesperrt. Ohne `sync`
   * endete invalidate schon mit den alten Daten. `geladen` ist false, wenn die Listen mangels Verbindung die alten sind.
   */
  async function arbeite<T extends Ende>(
    text: string,
    gesamt: number,
    ablauf: (steuerung: Steuerung) => Promise<T>,
    danach: (ergebnis: T, geladen: boolean) => void,
  ) {
    angehalten.current = false;
    setNotice(null);
    setFortschritt({ text, fertig: 0, gesamt, haeltAn: false });
    const ergebnis = await ablauf({
      weiter: () => !angehalten.current,
      fortschritt: (fertig) => setFortschritt({ text, fertig, gesamt, haeltAn: angehalten.current }),
    });
    const { geladen, meldung } = await neuLaden(ergebnis.meldung, probe, () => router.invalidate({ sync: true }));
    danach(ergebnis, geladen);
    setFortschritt(null);
    // Bekommt den Fokus: Die Karte mit dem Fortschritt hatte ihn und ist weg
    setNotice({ tone: ergebnis.gelungen && geladen ? "ok" : "danger", text: meldung, fokus: true });
  }

  const anhalten = () => {
    angehalten.current = true;
    setFortschritt((stand) => stand && { ...stand, haeltAn: true });
  };
  return { fortschritt, notice, arbeite, anhalten };
}
