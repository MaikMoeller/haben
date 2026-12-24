import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { getElsterAuftrag } from "../server/functions/eric.ts";

/** Abstand der Abfragen; ein ERiC-Lauf dauert Sekunden bis Minuten */
const ABSTAND_MS = 1_000;

/**
 * Wartet auf eine Übermittlung an ELSTER, die im Hintergrund läuft (#1300): Die Server-Funktion antwortet sofort mit dem
 * Auftrag, `abwarten` fragt dessen Stand ab und gibt das Ergebnis zurück, wie es früher direkt kam. Ein Fehler kommt als
 * Error mit der Meldung für den Nutzer; ist der Ausgang unklar, lädt vorher die Seite neu, damit die Klärung an der Abgabe
 * steht (`UebermittlungKlaeren`). Schließt der Nutzer den Tab, läuft die Übermittlung auf dem Server zu Ende.
 */
export function useElsterAuftrag() {
  const router = useRouter();
  const stand = useServerFn(getElsterAuftrag);
  return async function abwarten<R>(start: Promise<{ auftrag: string; ergebnis?: R }>): Promise<R> {
    const { auftrag } = await start;
    for (;;) {
      const s = await stand({ data: { id: auftrag } });
      if (s.status === "fertig") return s.ergebnis as R;
      if (s.status === "unklar") await router.invalidate();
      if (s.status !== "laeuft") throw new Error(s.meldung);
      await new Promise((resolve) => setTimeout(resolve, ABSTAND_MS));
    }
  };
}
