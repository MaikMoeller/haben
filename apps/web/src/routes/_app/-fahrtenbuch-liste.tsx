import { formatKm, GAP_LABEL, isLateTrip, TRIP_KIND_LABEL, type TripLogEntry, tripLogLines, type TripSpan } from "@haben/core";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";
import { Status } from "../../components/Status.tsx";
import { formatDate } from "../../lib/format.ts";
import { reverseTripFn } from "../../server/functions/fahrtenbuch.ts";

const tage = ({ startDate, endDate }: TripSpan) => (startDate === endDate ? formatDate(startDate) : `${formatDate(startDate)} – ${formatDate(endDate)}`);

const staende = ({ startKm, endKm }: TripSpan) =>
  startKm === endKm ? startKm.toLocaleString("de-DE") : `${startKm.toLocaleString("de-DE")} – ${endKm.toLocaleString("de-DE")}`;

const titelDer = ({ kind, destination }: TripLogEntry) => `${TRIP_KIND_LABEL[kind]}${destination && `: ${destination}`}`;

/** Was der Storno-Dialog nennt: dasselbe wie die Zeile (DESIGN.md, Rückfragen) */
const stornoFakten = (e: TripLogEntry) => [
  { label: "Datum", value: tage(e) },
  { label: "Eintrag", value: titelDer(e) },
  { label: "Kilometerstand", value: staende(e), strong: true },
];

function EintragZeile({ eintrag: e, busy, onStornieren }: { eintrag: TripLogEntry; busy: boolean; onStornieren: () => void }) {
  const storniert = e.reversedOn !== null;
  const angaben = [e.purpose, e.partner, e.detour && `Umweg: ${e.detour}`].filter(Boolean).join(" · ");
  return (
    <tr style={storniert ? { color: "var(--text-subtle)" } : undefined}>
      <td data-label="Datum">{tage(e)}</td>
      <td data-label="Eintrag" style={{ overflowWrap: "anywhere" }}>
        <span style={{ fontWeight: 500, textDecoration: storniert ? "line-through" : undefined }}>{titelDer(e)}</span>
        {angaben && <div className="small muted">{angaben}</div>}
      </td>
      <td data-label="Stand" className="num">
        {staende(e)}
      </td>
      <td data-label="Kilometer" className="num">
        {storniert || e.kind === "stand" ? "–" : formatKm(e.endKm - e.startKm)}
      </td>
      <td data-label="Erfasst am">
        {formatDate(e.recordedOn)}
        {!storniert && isLateTrip(e) && (
          <div>
            <Status tone="warn">Spät erfasst</Status>
          </div>
        )}
      </td>
      <td className="num">
        {e.reversedOn ? (
          <Status tone="danger" detail={`am ${formatDate(e.reversedOn)}`}>
            Storniert
          </Status>
        ) : (
          <button
            type="button"
            className="btn btn-sm btn-danger"
            disabled={busy}
            onClick={onStornieren}
            aria-label={`${titelDer(e)} vom ${tage(e)} stornieren`}
          >
            Stornieren
          </button>
        )}
      </td>
    </tr>
  );
}

function LueckeZeile({ luecke, onEintragen }: { luecke: TripSpan; onEintragen: (() => void) | null }) {
  return (
    <tr>
      <td data-label="Datum">{tage(luecke)}</td>
      <td data-label="Eintrag">
        <span style={{ fontWeight: 500 }}>{GAP_LABEL}</span>
        <div className="small muted">zählt als nicht betrieblich</div>
      </td>
      <td data-label="Stand" className="num">
        {staende(luecke)}
      </td>
      <td data-label="Kilometer" className="num">
        {formatKm(luecke.endKm - luecke.startKm)}
      </td>
      <td data-label="Erfasst am">–</td>
      <td className="num">
        {onEintragen && (
          <button type="button" className="btn btn-sm" onClick={onEintragen} aria-label={`${staende(luecke)} km als privat eintragen`}>
            Als privat eintragen
          </button>
        )}
      </td>
    </tr>
  );
}

/** Einträge und Lücken des Zeitraums, der höchste Kilometerstand oben */
export function FahrtenListe({
  entries,
  gaps,
  busy,
  run,
  onStorniert,
  onLuecke,
}: {
  entries: TripLogEntry[];
  gaps: TripSpan[];
  busy: boolean;
  run: (work: () => Promise<unknown>) => Promise<boolean>;
  onStorniert: () => Promise<void>;
  /** null: Das Fahrzeug ist archiviert, es nimmt nichts mehr an */
  onLuecke: ((luecke: TripSpan) => void) | null;
}) {
  const reverse = useServerFn(reverseTripFn);
  const [confirm, setConfirm] = useState<TripLogEntry | null>(null);

  function stornieren(id: string) {
    void run(async () => {
      await reverse({ data: id });
      await onStorniert();
    });
  }

  return (
    <>
      <ConfirmDialog
        open={confirm !== null}
        title={`${confirm ? TRIP_KIND_LABEL[confirm.kind] : ""} stornieren?`}
        facts={confirm ? stornoFakten(confirm) : undefined}
        confirmLabel="Stornieren"
        danger
        onConfirm={() => confirm && stornieren(confirm.id)}
        onClose={() => setConfirm(null)}
      >
        <p>Der Eintrag bleibt durchgestrichen stehen, auch im Export, und zählt nicht mehr mit. Zurücknehmen lässt sich das Storno nicht.</p>
      </ConfirmDialog>
      <table className="report-table stack-table">
        <thead>
          <tr>
            <th scope="col">Datum</th>
            <th scope="col">Eintrag</th>
            <th scope="col" className="num">
              Kilometerstand
            </th>
            <th scope="col" className="num">
              Kilometer
            </th>
            <th scope="col">Erfasst am</th>
            <th scope="col">
              <span className="visually-hidden">Aktion</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {tripLogLines(entries, gaps)
            .toReversed()
            .map((line) =>
              line.type === "gap" ? (
                <LueckeZeile key={`luecke-${line.gap.startKm}`} luecke={line.gap} onEintragen={onLuecke && (() => onLuecke(line.gap))} />
              ) : (
                <EintragZeile key={line.entry.id} eintrag={line.entry} busy={busy} onStornieren={() => setConfirm(line.entry)} />
              ),
            )}
        </tbody>
      </table>
    </>
  );
}
