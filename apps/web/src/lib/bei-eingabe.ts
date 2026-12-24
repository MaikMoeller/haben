import type { FormEvent } from "react";

/**
 * Auswahl, Kontrollkästchen und Radio melden ihre Wahl erst bei `change`, `input` kommt davor. Setzt jemand da schon einen
 * State, zeichnet Redact vor `change` neu und stellt ein gesteuertes Feld (`value`, `checked`) auf den alten Wert zurück: Die
 * Wahl ist weg, bevor das Feld sie meldet (#3857).
 */
export const waehltMitChange = (ziel: EventTarget | null) =>
  ziel instanceof HTMLSelectElement || (ziel instanceof HTMLInputElement && (ziel.type === "checkbox" || ziel.type === "radio"));

/**
 * Für ein `<form>`, das auf jede Eingabe hört: `<form {...beiEingabe(melden)}>`. Bei Auswahl und Kästchen hört es auf `change`
 * (`waehltMitChange`), sonst auf `input`: `change` kommt bei Textfeldern erst beim Verlassen, am Formular auch über
 * `onChange`, denn nur an Eingabefeldern selbst macht Redact daraus `input`.
 */
export function beiEingabe(melden: (event: FormEvent<HTMLFormElement>) => void) {
  const hoeren = (event: FormEvent<HTMLFormElement>) => {
    if (event.type === (waehltMitChange(event.target) ? "change" : "input")) melden(event);
  };
  return { onInput: hoeren, onChange: hoeren };
}
