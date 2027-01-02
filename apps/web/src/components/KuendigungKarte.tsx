import { type kuendigungstermin, tageBis } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { formatDate, relativeDays } from "../lib/format.ts";
import type { useAction } from "../lib/use-action.ts";
import { kuendigungTon } from "../lib/vertragslaufzeit.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Status } from "./Status.tsx";

type Termin = NonNullable<ReturnType<typeof kuendigungstermin>>;

/**
 * Der nächste Kündigungstermin neben dem Formular einer Vorlage (#4050), zum Abhaken. Ohne Haken ändert das Abhaken nur die
 * Erinnerung; mit Haken bekommt die Vorlage ihr Ende.
 */
export function KuendigungKarte({
  id,
  termin,
  ende = termin.vertragsende,
  heute,
  nextDate,
  texte,
  busy,
  run,
  abhaken,
  oeffnen,
}: {
  /** Vorlage */
  id: string;
  termin: Termin;
  /** Letzter Tag der Vorlage, den das Häkchen einträgt; ohne Angabe das Vertragsende */
  ende?: string;
  heute: string;
  /** Nächster Termin der Vorlage: Liegt er nach ihrem Ende, ist sie damit beendet */
  nextDate: string;
  texte: {
    /** Name des Häkchens, etwa „Dauerbeleg zum 30.04.2027 beenden“ */
    ende: (tag: string) => string;
    /** Folge des Häkchens, wenn bis dahin noch etwas entsteht bzw. nichts mehr */
    laeuftNoch: string;
    fertig: string;
  };
  abhaken: (eingabe: { data: { id: string; vertragsende: string; endeEintragen: boolean } }) => Promise<unknown>;
  oeffnen: (eingabe: { data: string }) => Promise<unknown>;
} & Pick<ReturnType<typeof useAction>, "busy" | "run">) {
  const router = useRouter();
  const [offen, setOffen] = useState(false);
  const [endeEintragen, setEndeEintragen] = useState(false);
  const vertragsende = formatDate(termin.vertragsende);
  const tage = tageBis(termin.kuendigenBis, heute);
  const ausfuehren = (arbeit: () => Promise<unknown>, erfolg: string) =>
    void run(async () => {
      await arbeit();
      await router.invalidate({ sync: true });
    }, erfolg);
  return (
    <section className="card stack" aria-labelledby="kuendigung-heading">
      <h2 id="kuendigung-heading">Kündigung</h2>
      <Status {...kuendigungTon(tage, termin.erledigt)} detail={`${termin.erledigt ? "" : `${relativeDays(tage)}, `}Vertragsende ${vertragsende}`}>
        {termin.erledigt ? "Abgehakt" : `Kündigen bis ${formatDate(termin.kuendigenBis)}`}
      </Status>
      <div>
        {termin.erledigt ? (
          <button type="button" className="btn" disabled={busy} onClick={() => ausfuehren(() => oeffnen({ data: id }), "Kündigung wieder offen.")}>
            Wieder öffnen
          </button>
        ) : (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              setEndeEintragen(false);
              setOffen(true);
            }}
          >
            Abhaken
          </button>
        )}
      </div>
      <ConfirmDialog
        open={offen}
        title={`Kündigung zum ${vertragsende} abhaken?`}
        confirmLabel="Abhaken"
        onConfirm={() => ausfuehren(() => abhaken({ data: { id, vertragsende: termin.vertragsende, endeEintragen } }), "Kündigung abgehakt.")}
        onClose={() => setOffen(false)}
      >
        <p>
          Hake ab, wenn du gekündigt hast oder der Vertrag weiterlaufen soll. Haben erinnert dann nicht mehr an diesen Tag. Hast du gekündigt, setze auch das
          Häkchen.
        </p>
        <div className="checkbox-hinted">
          <label className="checkbox">
            <input type="checkbox" checked={endeEintragen} onChange={(e) => setEndeEintragen(e.target.checked)} aria-describedby="kuendigung-ende-hinweis" />
            {texte.ende(formatDate(ende))}
          </label>
          <span id="kuendigung-ende-hinweis" className="field-hint">
            {nextDate > ende ? texte.fertig : texte.laeuftNoch} Speichere vorher, was im Formular noch offen ist.
          </span>
        </div>
      </ConfirmDialog>
    </section>
  );
}
