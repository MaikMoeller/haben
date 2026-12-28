import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { type Erinnerung, type ErinnerungsDaten, erinnerungenFreigeben } from "../lib/erinnerungen.ts";
import { getErinnerungen, runErinnerungen } from "../server/functions/zahlungserinnerung.ts";
import { useArbeit } from "./use-arbeit.ts";

/** Auswahl einer Liste. Gemerkt ist nur, was von der Vorauswahl abweicht: Neu geladene Zeilen bekommen sie so von selbst */
function useAuswahl<T extends { id: string }>(liste: readonly T[], vorausgewaehlt: (zeile: T) => boolean = () => true) {
  const [umgeschaltet, setUmgeschaltet] = useState<ReadonlySet<string>>(new Set());
  const auswahl = liste.filter((e) => vorausgewaehlt(e) !== umgeschaltet.has(e.id));
  const umschalten = (id: string) =>
    setUmgeschaltet((vorher) => {
      const neu = new Set(vorher);
      if (!neu.delete(id)) neu.add(id);
      return neu;
    });
  const alle = () => {
    const waehlen = auswahl.length < liste.length;
    setUmgeschaltet(new Set(liste.filter((e) => vorausgewaehlt(e) !== waehlen).map((e) => e.id)));
  };
  return { liste, auswahl, umschalten, alle };
}

/** Zustand der Seite „Zahlungserinnerungen freigeben“ (#4064): auswählen, senden und zeigen, was nicht hinausging */
export function useErinnerungen({ bereit, angehalten, nichtGesendet }: ErinnerungsDaten) {
  const senden = useServerFn(runErinnerungen);
  const { fortschritt, notice, arbeite, anhalten } = useArbeit(() => getErinnerungen());
  const vorbereitet = useAuswahl(bereit);
  // Eine unterbrochene kann schon beim Kunden sein: Wer sie noch einmal schickt, wählt sie selbst
  const gescheitert = useAuswahl(nichtGesendet, (e) => !e.unterbrochen);
  const [abgelehnt, setAbgelehnt] = useState<Awaited<ReturnType<typeof erinnerungenFreigeben>>["nichtFreigegeben"]>([]);
  // Was unten mit seinem Grund steht, steht oben nicht noch einmal
  const unten = new Set([...angehalten, ...nichtGesendet].map((e) => e.id));
  const nichtFreigegeben = abgelehnt.filter((e) => !unten.has(e.id));

  const onSenden = (erinnerungen: readonly Erinnerung[]) =>
    arbeite(
      "Zahlungserinnerungen senden",
      erinnerungen.length,
      (steuerung) => erinnerungenFreigeben(erinnerungen, (teil) => senden({ data: { auswahl: teil } }), steuerung),
      (ende) => setAbgelehnt(ende.nichtFreigegeben),
    );

  return { vorbereitet, gescheitert, nichtFreigegeben, fortschritt, notice, anhalten, onSenden };
}
