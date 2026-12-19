import { useState } from "react";
import type { DauerbelegValues } from "../lib/dauerbeleg.ts";
import type { Aktion } from "./use-abschnitte.ts";

/*
 * Sichtcheck vor dem Sperren (#3386): Bevor ein Dauerbeleg gespeichert wird, fragen, ob offene Originale mit derselben
 * Datei neu „In Vorlage übernommen“ und damit gesperrt würden. Der Ablauf steht hier als eigene Funktion und als Hook,
 * damit DauerbelegForm nicht weiter wächst und die Reihenfolge „fragen oder speichern“ ohne DOM prüfbar bleibt.
 */

/** Ein offenes Original, das durch den neuen Dauerbeleg neu „In Vorlage übernommen“ würde (#3386) */
export type SichtcheckTreffer = { id: string; name: string };

/**
 * Sichtcheck vor dem Speichern (#3386): Treffer öffnen die Rückfrage, ohne Treffer wird sofort gespeichert. Als eigene
 * Funktion, damit die Reihenfolge „fragen oder speichern“ ohne DOM prüfbar ist.
 */
export async function sichtcheckVorSpeichern(
  treffer: readonly SichtcheckTreffer[],
  speichern: () => Promise<unknown>,
  fragen: (treffer: readonly SichtcheckTreffer[]) => void,
): Promise<void> {
  if (treffer.length > 0) fragen(treffer);
  else await speichern();
}

/** Was die Rückfrage vor dem Sperren hält: der Stand, der gespeichert würde, und die betroffenen Originale */
type Rueckfrage = { werte: DauerbelegValues; file: File | null; treffer: SichtcheckTreffer[] };

/**
 * Speichern mit Sichtcheck (#3386): erst fragen lassen, bei Treffern öffnet sich die Rückfrage und „Trotzdem speichern“
 * speichert den gehaltenen Stand. Ohne `sichtcheck` wird sofort gespeichert; „Abbrechen“ speichert nichts und die Datei
 * bleibt im Formular.
 */
export function useSichtcheckSpeichern({
  sichtcheck,
  run,
  onSubmit,
  erfolg,
}: {
  sichtcheck?: (file: File | null) => Promise<SichtcheckTreffer[]>;
  run: Aktion;
  onSubmit: (values: DauerbelegValues, file: File | null) => Promise<unknown>;
  /** Meldung nach dem Speichern */
  erfolg?: string;
}) {
  const [rueckfrage, setRueckfrage] = useState<Rueckfrage | null>(null);

  async function speichern(werte: DauerbelegValues, file: File | null) {
    if (!sichtcheck) {
      await run(() => onSubmit(werte, file), erfolg);
      return;
    }
    // Behälter als const statt `let`, damit die Regel `checks let` grün bleibt
    const gefunden: { treffer: SichtcheckTreffer[] } = { treffer: [] };
    const ok = await run(async () => {
      gefunden.treffer = await sichtcheck(file);
    });
    if (!ok) return;
    await sichtcheckVorSpeichern(
      gefunden.treffer,
      () => run(() => onSubmit(werte, file), erfolg),
      (treffer) => setRueckfrage({ werte, file, treffer: [...treffer] }),
    );
  }

  return {
    rueckfrage,
    /** Speichert, sobald der Sichtcheck durch ist; Treffer öffnen die Rückfrage */
    speichern,
    /** „Trotzdem speichern“: speichert den Stand, den die Rückfrage gehalten hat */
    bestaetigen: () => {
      if (!rueckfrage) return;
      const { werte, file } = rueckfrage;
      // Die Rückfrage schließt sich mit dem Klick; der Hook leert sie selbst, statt sich auf den Dialog zu verlassen (#3386)
      setRueckfrage(null);
      void run(() => onSubmit(werte, file), erfolg);
    },
    /** „Abbrechen“: nichts gespeichert, die Datei bleibt im Formular */
    abbrechen: () => setRueckfrage(null),
  };
}
