import { formatEuro } from "@haben/core";
import { formatDate } from "../../lib/format.ts";
import type { getAuszugKandidaten } from "../../server/functions/bank-auszuege.ts";

export type Kandidat = Awaited<ReturnType<typeof getAuszugKandidaten>>[number];

/** Die Umsätze zum Zeitraum als Kästchen; vorgewählt sind die im Zeitraum, die davor und danach sind gekennzeichnet */
export function UmsatzAuswahl({
  kandidaten,
  laedt,
  gewaehlt,
  onWahl,
}: {
  kandidaten: Kandidat[] | null;
  laedt: boolean;
  gewaehlt: (k: Kandidat) => boolean;
  onWahl: (id: string, an: boolean) => void;
}) {
  if (!kandidaten) return <p className="small muted">{laedt ? "Lädt …" : "Die Umsätze erscheinen, sobald der Zeitraum steht."}</p>;
  if (kandidaten.length === 0) return <p className="small muted">Keine Umsätze in diesem Zeitraum, die auf keinem anderen Auszug liegen.</p>;
  return (
    <fieldset className="korrektur-auswahl">
      <legend>Umsätze auf diesem Auszug</legend>
      {kandidaten.map((k) => (
        <label key={k.id} className="checkbox">
          <input type="checkbox" checked={gewaehlt(k)} onChange={(e) => onWahl(k.id, e.target.checked)} />
          <span className="korrektur-bezeichnung">
            {formatDate(k.bookingDate)} · {k.counterpartyName || "–"}
            <span className="small muted">{[!k.imZeitraum && "außerhalb des Zeitraums", k.dublette && "Dublette", k.purpose].filter(Boolean).join(" · ")}</span>
          </span>
          <span className="amount">
            {k.amount > 0 ? "+" : "−"}
            {formatEuro(Math.abs(k.amount))}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
