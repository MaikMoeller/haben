import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useState } from "react";
import { nachPruefung } from "../lib/felder-pruefen.ts";
import { useAction } from "../lib/use-action.ts";
import { saveLiquiditaetZahlungsverhalten } from "../server/functions/liquiditaet.ts";
import { NoticeBanner } from "./NoticeBanner.tsx";

/**
 * Schalter „Zahlungsverhalten einrechnen“ (#2759): Forderungen stehen an dem Tag, an dem der Kunde erfahrungsgemäß zahlt.
 * Der Inhaber ändert ihn, die Steuerberatung sieht die Wahl.
 */
export function ZahlungsverhaltenKarte({ aktiv, aendern }: { aktiv: boolean; aendern: boolean }) {
  const router = useRouter();
  const save = useServerFn(saveLiquiditaetZahlungsverhalten);
  const { busy, notice, run } = useAction();
  const [wahl, setWahl] = useState(aktiv);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(
      async () => {
        await save({ data: { zahlungsverhalten: wahl } });
        await router.invalidate();
      },
      wahl ? "Gespeichert. Die Vorschau rechnet mit dem Zahlungsverhalten." : "Gespeichert. Die Vorschau rechnet zur Fälligkeit.",
    );
  }

  return (
    <section className="card" aria-labelledby="liq-zahlungsverhalten-titel">
      <h2 id="liq-zahlungsverhalten-titel">Zahlungsverhalten einrechnen</h2>
      <p className="small muted" style={{ margin: 0 }}>
        Forderungen stehen an dem Tag, an dem der Kunde erfahrungsgemäß zahlt: Fälligkeit plus Median der Tage über Fälligkeit aus seinen bezahlten Rechnungen
        der letzten 12 Monate, ab drei Rechnungen. Lastschriften und Kunden ohne Verlauf bleiben bei der Fälligkeit.
      </p>
      {aendern ? (
        <form noValidate className="stack" style={{ gap: 12 }} onSubmit={nachPruefung((e) => void onSubmit(e))}>
          <label className="checkbox">
            <input type="checkbox" checked={wahl} onChange={(e) => setWahl(e.target.checked)} /> Zahlungsverhalten einrechnen
          </label>
          <div className="actions">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Speichern
            </button>
          </div>
          <NoticeBanner notice={notice} />
        </form>
      ) : (
        <p style={{ margin: 0 }}>{aktiv ? "An" : "Aus"}</p>
      )}
    </section>
  );
}
