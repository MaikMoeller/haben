import { kalenderjahr } from "@haben/core";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { sperrendePunkte, type Punkt } from "../../lib/jahresabschluss.ts";
import { afaBuchenTexte, afaVorSteuern, type AbschlussAfaStand, ohneAfa } from "../../lib/offene-afa.ts";
import { useAfaBuchen } from "../AfaBuchen.tsx";
import { NoticeBanner } from "../NoticeBanner.tsx";

/** Was die Karte vom Jahresabschluss liest (getJahresabschluss) */
interface PunkteDaten {
  year: number;
  /** Letzter Tag des Wirtschaftsjahres (JJJJ-MM-TT) */
  stichtag: string;
  kapitalgesellschaft: boolean;
  issues: readonly (Punkt & { text: string; laufend?: true | undefined })[];
  afaBuchen: AbschlussAfaStand | null;
}

/** Was am Jahr noch zu klären ist; fehlende AfA lässt sich hier buchen (#3545) */
export function OffenePunkte({ data }: { data: PunkteDaten }) {
  const { year, stichtag, issues, afaBuchen, kapitalgesellschaft } = data;
  // Die Meldung nach dem Buchen steht außerhalb der Karte: Mit dem letzten Punkt fällt die Karte weg
  const afa = useAfaBuchen(afaBuchen ?? ohneAfa(year), {
    person: !kapitalgesellschaft,
    zuDenAnlagen: true,
  });
  const sperrend = new Set(sperrendePunkte(data));
  const wannId = useId();
  const wann =
    afaBuchen &&
    wannBuchen(
      afaBuchen,
      issues.some((i) => i.laufend),
    );
  return (
    <>
      {issues.length > 0 && (
        <section className="card" aria-labelledby="issues-heading">
          <h2 id="issues-heading" style={{ marginTop: 0 }}>
            Offene Punkte
          </h2>
          <ul className="stack" style={{ margin: 0, gap: 4 }}>
            {issues.map((i) => (
              <li key={i.text}>
                {sperrend.has(i) ? "Vor dem Abschluss: " : ""}
                {i.text}
              </li>
            ))}
          </ul>
          {wann && (
            <p id={wannId} className="small muted" style={{ maxWidth: 760 }}>
              {wann}
              {afaBuchen?.buchbar && afaBuchen.steuern === "rueckstellung" && (
                <>
                  {" "}
                  <Link to="/buchungen" search={{ jahr: kalenderjahr(stichtag), monat: Number(stichtag.slice(5, 7)) }}>
                    Zu den Buchungen
                  </Link>
                </>
              )}
            </p>
          )}
          {afaBuchen &&
            (afaBuchen.buchbar ? (
              <div className="actions" style={wann ? undefined : { marginTop: 12 }}>
                <button type="button" className="btn" onClick={afa.oeffnen} disabled={afa.busy} aria-describedby={wann ? wannId : undefined}>
                  {afa.titel}
                </button>
              </div>
            ) : (
              <p style={{ marginBottom: 0 }}>
                <Link to="/anlagen" search={{ jahr: year }}>
                  Zu den Anlagen
                </Link>
              </p>
            ))}
        </section>
      )}
      {afa.rueckfrage}
      <NoticeBanner notice={afa.notice} />
    </>
  );
}

/** Wann die AfA zu buchen ist: Hängen Steuern an ihr, vor den Rückstellungen, sonst auch erst mit dem Abschluss */
function wannBuchen(stand: AbschlussAfaStand, laufend: boolean): string | null {
  const { was } = afaBuchenTexte(stand);
  if (!stand.buchbar) {
    return laufend
      ? "Buchen lässt sich das Jahr ab dem letzten Monat des Wirtschaftsjahres und erst nach früheren Jahren."
      : "Zuerst sind frühere Jahre zu buchen.";
  }
  if (laufend) return null;
  return stand.steuern ? afaVorSteuern(was, stand.steuern) : `Buche die ${was} hier oder zusammen mit dem Abschluss.`;
}
