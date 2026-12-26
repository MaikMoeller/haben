import { useId } from "react";
import type { Notice } from "../lib/use-action.ts";
import { NoticeBanner } from "./NoticeBanner.tsx";

/*
 * Privater Umsatz auf einem privaten Konto (#1088). „Privat", Zinserträge, Geldtransit und Spenden sind dort gesperrt; eine
 * private Steuererstattung ließe sich also nur buchen, indem man sie zum Betriebsvorgang macht. Statt sie als offenen Posten
 * zu zeigen, kennzeichnet der Betreiber sie einmal: Sie bleibt ungebucht, zählt nicht als offen, und die EÜR bleibt
 * unberührt. Auf einem gemischt genutzten Konto (#2864) stehen daneben betriebliche Umsätze, die man zuordnet.
 */

/**
 * Der Panel eines gekennzeichneten Umsatzes: „Zuordnen", „Direkt buchen" und „Aufteilen" wären eine zweite Aussage zum
 * selben Vorgang; sie gelten erst, wenn die Kennzeichnung aufgehoben ist.
 */
export function PrivatUmsatz({ busy, notice, onAufheben }: { busy: boolean; notice: Notice; onAufheben: () => void }) {
  return (
    <>
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <div className="section-label">Privat, kein Betriebsvorgang</div>
        <p className="small muted" style={{ margin: 0 }}>
          Der Umsatz bleibt ungebucht, zählt nicht als offener Posten, und die EÜR bleibt wie sie ist. Zum Buchen die Kennzeichnung aufheben.
        </p>
      </div>
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={onAufheben}>
          Kennzeichnung aufheben
        </button>
      </div>
      <NoticeBanner notice={notice} />
    </>
  );
}

/** Angebot an einem offenen Umsatz des privaten Kontos, ihn aus den offenen Posten zu nehmen */
export function PrivatKennzeichnen({ busy, onKennzeichnen }: { busy: boolean; onKennzeichnen: () => void }) {
  const hinweis = useId();
  return (
    <div className="actions">
      <button type="button" className="btn" disabled={busy} onClick={onKennzeichnen} aria-describedby={hinweis}>
        Privat, kein Betriebsvorgang
      </button>
      <span className="small muted" id={hinweis}>
        Nur für rein private Umsätze: Haben bucht nichts und nimmt ihn aus den offenen Posten. Betriebliche ordnest du unten zu.
      </span>
    </div>
  );
}
