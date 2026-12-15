import { ConfirmDialog } from "../../../components/ConfirmDialog.tsx";
import { type FaelligeUebersicht, rueckfrageAngaben } from "./-faellige.ts";

/** Rückfrage vor dem Lauf „fällige jetzt anlegen“ (#3094): erst ihre Aktion startet den Lauf, Abbrechen legt nichts an */
export function FaelligeRueckfrage({
  open,
  uebersicht,
  onConfirm,
  onClose,
}: {
  open: boolean;
  uebersicht: FaelligeUebersicht;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const angaben = rueckfrageAngaben(uebersicht);
  if (!angaben) return null;
  return (
    <ConfirmDialog open={open} title={angaben.titel} confirmLabel={angaben.aktion} facts={angaben.facts} onConfirm={onConfirm} onClose={onClose}>
      <p>{angaben.text}</p>
    </ConfirmDialog>
  );
}
