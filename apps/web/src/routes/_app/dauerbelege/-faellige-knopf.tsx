import { knopfText } from "./-faellige.ts";

/** Knopf „fällige jetzt anlegen“: nennt die Belege, die der Lauf jetzt anlegt (#3094); bei 0 fälligen steht er nicht da */
export function FaelligeJetztAnlegen({ anzahl, busy, onRun }: { anzahl: number; busy: boolean; onRun: () => void }) {
  if (anzahl <= 0) return null;
  return (
    <button type="button" className="btn" onClick={onRun} disabled={busy}>
      {knopfText(anzahl)}
    </button>
  );
}
