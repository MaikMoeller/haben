import { useEffect, useRef } from "react";

/** Wartet nach dem Blur, bis der Browser den neuen Fokus an Hilfstechnik gemeldet hat. */
export function useNachFokuswechsel() {
  const frame = useRef(0);
  const abbrechen = () => cancelAnimationFrame(frame.current);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const nachFokuswechsel = (aktion: () => void) => {
    abbrechen();
    frame.current = requestAnimationFrame(() => {
      frame.current = requestAnimationFrame(aktion);
    });
  };
  return { nachFokuswechsel, abbrechen };
}
