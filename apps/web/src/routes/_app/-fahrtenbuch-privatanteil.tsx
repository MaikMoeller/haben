import { formatEuro, formatKm, isZmJahr } from "@haben/core";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type ReactNode, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";
import { NewTabLink } from "../../components/NewTabLink.tsx";
import { Status } from "../../components/Status.tsx";
import { formatDate } from "../../lib/format.ts";
import { reversePrivateUseFn } from "../../server/functions/fahrtenbuch.ts";
import type { PrivateUseListEntry, PrivateUseOverview } from "../../server/modules/fahrtenbuch/index.ts";
import { privatanteilFuer, stornoFakten, zeitraumName } from "./-fahrtenbuch-privatanteil-vorschau.ts";

/* Karte „Privatanteil“ (#1092): was für das betriebliche Fahrzeug im Jahr gebucht ist, mit Buchen und Stornieren */

const DOKU = "https://haben.app/fahrtenbuch.html#privatanteil-buchen";

function Zeile({ buchung: p, busy, onStornieren }: { buchung: PrivateUseListEntry; busy: boolean; onStornieren: () => void }) {
  return (
    <tr style={p.reversedOn ? { color: "var(--text-subtle)" } : undefined}>
      <td data-label="Zeitraum" style={{ overflowWrap: "anywhere" }}>
        <span style={{ fontWeight: 500, textDecoration: p.reversedOn ? "line-through" : undefined }}>{zeitraumName(p)}</span>
        <div className="small muted">{[p.isSettlement && "Ausgleich zu den Zeiträumen", p.partner, p.note].filter(Boolean).join(" · ")}</div>
        {p.kmChanged &&
          (isZmJahr(p) ? (
            <Status tone="warn" emphasis="notice" detail="Storniere das Jahr und buche es neu">
              Kilometer geändert
            </Status>
          ) : (
            <Status tone="warn" detail="Der Jahresausgleich gleicht das aus">
              Kilometer geändert
            </Status>
          ))}
      </td>
      <td data-label="Private Kilometer" className="num">
        {formatKm(p.totalKm - p.businessKm)}
      </td>
      <td data-label="Entnahme" className="num">
        {formatEuro(p.withdrawal)}
      </td>
      <td data-label="Umsatzsteuer" className="num">
        {formatEuro(p.vat)}
      </td>
      <td className="num">
        {p.reversedOn ? (
          <Status tone="danger" detail={`am ${formatDate(p.reversedOn)}`}>
            Storniert
          </Status>
        ) : p.settledByYear ? (
          <span className="small muted">Zuerst das Jahr stornieren</span>
        ) : (
          <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={onStornieren} aria-label={`${privatanteilFuer(p)} stornieren`}>
            Stornieren
          </button>
        )}
      </td>
    </tr>
  );
}

function Tabelle({ postings, busy, onStornieren }: { postings: PrivateUseListEntry[]; busy: boolean; onStornieren: (p: PrivateUseListEntry) => void }) {
  return (
    <table className="report-table stack-table">
      <thead>
        <tr>
          <th scope="col">Zeitraum</th>
          <th scope="col" className="num">
            Private Kilometer
          </th>
          <th scope="col" className="num">
            Entnahme
          </th>
          <th scope="col" className="num">
            Umsatzsteuer
          </th>
          <th scope="col">
            <span className="visually-hidden">Aktion</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {postings.map((p) => (
          <Zeile key={p.id} buchung={p} busy={busy} onStornieren={() => onStornieren(p)} />
        ))}
      </tbody>
    </table>
  );
}

/** Warum sich gerade nichts buchen lässt; null, wenn etwas offen ist */
function hinderung({ problem, periods, postings }: PrivateUseOverview): ReactNode {
  if (problem) {
    return (
      <>
        {problem} <Link to="/anlagen">Zu den Anlagen</Link>
      </>
    );
  }
  if (periods.length > 0) return null;
  if (postings.some((p) => !p.reversedOn && isZmJahr(p))) return null;
  return "Buchen lässt sich ein Zeitraum ab seinem letzten Tag, wenn darin private Kilometer stehen.";
}

export function PrivatanteilKarte({
  overview,
  busy,
  run,
  onBuchen,
  onStorniert,
}: {
  overview: PrivateUseOverview;
  busy: boolean;
  run: (work: () => Promise<unknown>) => Promise<boolean>;
  onBuchen: () => void;
  onStorniert: (meldung: string) => Promise<void>;
}) {
  const reverse = useServerFn(reversePrivateUseFn);
  const [confirm, setConfirm] = useState<PrivateUseListEntry | null>(null);
  const grund = hinderung(overview);

  function stornieren(buchung: PrivateUseListEntry) {
    void run(async () => {
      await reverse({ data: buchung.id });
      await onStorniert(`${privatanteilFuer(buchung)} storniert.`);
    });
  }

  return (
    <section className="card" aria-labelledby="privatanteil-heading">
      <div className="editor-karten-kopf">
        <h2 id="privatanteil-heading">Privatanteil {overview.year}</h2>
        {!overview.problem && overview.periods.length > 0 && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onBuchen}>
            Privatanteil buchen
          </button>
        )}
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Der private Teil der Fahrzeugkosten ist eine Entnahme. Haben rechnet ihn aus den Kilometern und den Kosten, die du einträgst.{" "}
        <NewTabLink href={DOKU}>Mehr dazu</NewTabLink>
      </p>
      {overview.postings.length > 0 && <Tabelle postings={overview.postings} busy={busy} onStornieren={setConfirm} />}
      {grund && <p style={{ margin: 0 }}>{grund}</p>}
      <ConfirmDialog
        open={confirm !== null}
        title={`${confirm ? privatanteilFuer(confirm) : "Privatanteil"} stornieren?`}
        facts={confirm ? stornoFakten(confirm) : undefined}
        confirmLabel="Stornieren"
        danger
        onConfirm={() => confirm && stornieren(confirm)}
        onClose={() => setConfirm(null)}
      >
        <p>
          Haben bucht den Betrag zum {confirm && formatDate(confirm.date)} gegen. Die Zeile bleibt durchgestrichen stehen, danach lässt sich der Zeitraum neu
          buchen.
        </p>
      </ConfirmDialog>
    </section>
  );
}
