import { useRouteContext, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useId, useState } from "react";
import { MELDUNGEN_FRAGE, MELDUNGEN_HINWEIS, MELDUNGEN_OPTIONEN } from "../lib/bereiche.ts";
import { useAction } from "../lib/use-action.ts";
import { saveBereicheSetting } from "../server/functions/einrichtung.ts";
import { NoticeBanner } from "./NoticeBanner.tsx";

/**
 * Einstellungen › ELSTER: wer die Meldungen abgibt (#3248). „Meldungen gibt die Steuerberatung ab“ ist die ausgeblendete
 * Funktion `elsterhinweise` (lib/bereiche.ts), derselbe Wert wie in der Einrichtung und unter Bereiche. Ein Klick speichert
 * sofort; die Optionsfelder bleiben beim Speichern bedienbar und behalten den Fokus (wie BereicheCard), ein Klick währenddessen
 * zählt nicht.
 */
export function ElsterMeldungenCard() {
  const { ausgeblendet } = useRouteContext({ from: "/_app" });
  const router = useRouter();
  const save = useServerFn(saveBereicheSetting);
  const { busy, notice, run } = useAction();
  const gespeichert = !ausgeblendet.includes("elsterhinweise");
  // Die Auswahl folgt dem Klick sofort; schlägt das Speichern fehl, gilt wieder der gespeicherte Stand
  const [selbst, setSelbst] = useState(gespeichert);
  useEffect(() => setSelbst(gespeichert), [gespeichert]);
  const id = useId();

  function waehlen(wert: boolean) {
    if (busy || wert === selbst) return;
    setSelbst(wert);
    const naechste = wert ? ausgeblendet.filter((s) => s !== "elsterhinweise") : [...ausgeblendet, "elsterhinweise"].sort();
    void run(
      async () => {
        await save({ data: { ausgeblendet: naechste } });
        await router.invalidate();
      },
      wert ? "Die ELSTER-Hinweise stehen wieder in der Übersicht." : "Die ELSTER-Hinweise sind in der Übersicht ausgeblendet.",
    ).then((ok) => {
      if (!ok) setSelbst(gespeichert);
    });
  }

  return (
    <section className="card stack" aria-labelledby={`${id}-titel`}>
      <h2 id={`${id}-titel`}>{MELDUNGEN_FRAGE}</h2>
      <fieldset className="choice-group" aria-labelledby={`${id}-titel`} aria-describedby={`${id}-hinweis`}>
        <p id={`${id}-hinweis`} className="small muted" style={{ margin: 0 }}>
          {MELDUNGEN_HINWEIS} Was die Steuerberatung abgegeben hat, vermerkst du dort unter „Schon anders abgegeben?“.
        </p>
        {MELDUNGEN_OPTIONEN.map((option) => (
          <label key={String(option.value)} className="checkbox">
            <input type="radio" name={`${id}-meldungen`} checked={selbst === option.value} onChange={() => waehlen(option.value)} />
            {option.label}
          </label>
        ))}
      </fieldset>
      <NoticeBanner notice={notice} />
    </section>
  );
}
