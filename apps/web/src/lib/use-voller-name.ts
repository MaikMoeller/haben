import { type PointerEvent, useEffect, useRef, useState } from "react";
import { DESKTOP_MEDIA } from "./use-einklapp-kuerzel.ts";

/**
 * Den Firmennamen unter „Haben“ ganz zeigen, wenn die Navigation ihn kürzt (zwei Zeilen am Desktop, #504): beim Überfahren
 * und mit Fokus auf dem Link oder Knopf, an den `anker` kommt. Am Handy gibt es kein Aufklappen.
 */
export function useVollerName() {
  const nameRef = useRef<HTMLSpanElement>(null);
  const [voll, setVoll] = useState<string | null>(null);
  function aufklappen() {
    const name = nameRef.current;
    if (name && window.matchMedia(DESKTOP_MEDIA).matches && name.scrollHeight > name.clientHeight + 1) setVoll(name.textContent);
  }
  const zuklappen = () => setVoll(null);
  // Der Zeiger schließt den Namen nicht, solange der Anker per Tastatur fokussiert ist (WCAG 1.4.13, „persistent“); nach einem Mausklick hat er Fokus ohne :focus-visible, dann schließt das Verlassen ihn
  const zeigerWeg = (event: PointerEvent<HTMLElement>) => {
    if (!event.currentTarget.matches(":focus-visible")) setVoll(null);
  };
  // Escape schließt den aufgeklappten Namen auch dann, wenn nur der Zeiger darauf steht und der Fokus woanders ist (WCAG 1.4.13)
  useEffect(() => {
    if (voll === null) return;
    function zu(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      // Vor den Tasten der Seite (Esc in der Belegansicht geht sonst zurück zur Liste)
      event.preventDefault();
      event.stopPropagation();
      setVoll(null);
    }
    window.addEventListener("keydown", zu, true);
    return () => window.removeEventListener("keydown", zu, true);
  }, [voll]);
  return { nameRef, voll, zuklappen, anker: { onPointerEnter: aufklappen, onFocus: aufklappen, onPointerLeave: zeigerWeg, onBlur: zuklappen } };
}
