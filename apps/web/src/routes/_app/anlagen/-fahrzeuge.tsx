import { CAR_DRIVES, formatEuro, PRIVATE_USE_RATE_LABELS } from "@haben/core";
import { Link } from "@tanstack/react-router";
import { Status } from "../../../components/Status.tsx";
import { formatDate } from "../../../lib/format.ts";
import type { getAssets } from "../../../server/functions/assets.ts";

type Fahrzeug = Awaited<ReturnType<typeof getAssets>>["vehicles"][number];

/**
 * Gemietete und geleaste Fahrzeuge unter dem Anlagenverzeichnis (#3085): Privatnutzung im Jahr, gebucht mit dem Knopf zum Buchen des Jahres unter Anlagen.
 * Es stehen nur Fahrzeuge da, die im Jahr genutzt werden.
 */
export function GeleasteFahrzeuge({ fahrzeuge, jahr }: { fahrzeuge: Fahrzeug[]; jahr: number }) {
  const imJahr = fahrzeuge.filter((f) => f.privateUseYear.months.length > 0 || f.bookedYears.includes(jahr));
  return (
    <section className="card stack" aria-labelledby="fahrzeuge-heading">
      <h2 id="fahrzeuge-heading">Gemietete und geleaste Fahrzeuge</h2>
      <p className="small muted" style={{ margin: 0 }}>
        Privatnutzung nach der 1-%-Regel für Fahrzeuge, die nicht im Anlagenverzeichnis stehen.
      </p>
      {imJahr.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          {fahrzeuge.length === 0 ? "Noch keine erfasst." : `Keins in ${jahr}.`}
        </p>
      ) : (
        <div className="table fahrzeug-liste">
          <div className="table-row head fahrzeug-cols">
            <div>Fahrzeug</div>
            <div>Zeitraum</div>
            <div className="num">Listenpreis</div>
            <div className="num">Entnahme</div>
            <div className="num">Umsatzsteuer</div>
            <div>Status</div>
          </div>
          {imJahr.map((f) => (
            <Link key={f.id} to="/anlagen/fahrzeuge/$id" params={{ id: f.id }} className="table-row fahrzeug-cols">
              <div>
                {f.name}
                <div className="small muted">
                  {CAR_DRIVES[f.drive]} · {PRIVATE_USE_RATE_LABELS[f.rate]} je Monat · {f.privateUseYear.months.length}{" "}
                  {f.privateUseYear.months.length === 1 ? "Monat" : "Monate"}
                </div>
              </div>
              <div className="small">
                ab {formatDate(f.leaseStart)}
                {f.leaseEnd && <div className="muted">bis {formatDate(f.leaseEnd)}</div>}
                {f.openingDate && <div className="muted">in Haben ab {formatDate(f.openingDate)}</div>}
              </div>
              <div className="num">{formatEuro(f.listPrice)}</div>
              <div className="num">{formatEuro(f.privateUseYear.withdrawal)}</div>
              <div className="num">{formatEuro(f.privateUseYear.vat)}</div>
              <div>{f.bookedYears.includes(jahr) ? <Status tone="ok">Gebucht</Status> : f.pending ? <Status detail="nicht gebucht">Offen</Status> : null}</div>
            </Link>
          ))}
        </div>
      )}
      <Link to="/anlagen/fahrzeuge/neu" className="btn" style={{ alignSelf: "flex-start" }}>
        Fahrzeug erfassen
      </Link>
    </section>
  );
}
