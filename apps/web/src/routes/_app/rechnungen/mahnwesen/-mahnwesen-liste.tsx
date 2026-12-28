import { DUNNING_LEVELS, daysOverdue, formatEuro, type DunningLevel } from "@haben/core";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { MoreActionsMenu } from "../../../../components/MoreActionsMenu.tsx";
import { NewTabLink } from "../../../../components/NewTabLink.tsx";
import { formatDate } from "../../../../lib/format.ts";
import type { getOverdue } from "../../../../server/functions/dunning.ts";
import { fremdeStufe, fristText, ratenWort, tageText } from "./-mahnung-texte.ts";

export type OverdueItem = Awaited<ReturnType<typeof getOverdue>>["items"][number];

/** Die Spalten beider Listen; die letzten zwei füllt der Aufrufer */
function Row({ invoice, today, last, action }: { invoice: OverdueItem; today: string; last: ReactNode; action: ReactNode }) {
  // Bei einer Ratenzahlung (#4065) fehlt nur ein Teil des offenen Betrags
  const { betrag, raten } = invoice.faellig;
  return (
    <div className="table-row dunning-cols">
      <div className="mono small">
        <Link to="/rechnungen/$id" params={{ id: invoice.id }}>
          {invoice.number}
        </Link>
      </div>
      <div>{invoice.customer}</div>
      <div className="small">
        {tageText(daysOverdue(invoice.dueDate, today))}
        {/* In der schmalen Ansicht entfällt die Zeile darunter, die Rate steht dann hier */}
        <span className="overdue-word"> überfällig{raten && `, ${ratenWort(raten)}`}</span>
        <div className="muted">
          {raten && `${ratenWort(raten)}, `}fällig {formatDate(invoice.dueDate)}
        </div>
      </div>
      <div className="num">
        {formatEuro(betrag)}
        {betrag !== invoice.open && <div className="small muted">von {formatEuro(invoice.open)}</div>}
      </div>
      <div className="small">{last}</div>
      <div className="dunning-actions">{action}</div>
    </div>
  );
}

function Head({ letzte }: { letzte: string }) {
  return (
    <div className="table-row head dunning-cols">
      <div>Rechnung</div>
      <div>Kunde</div>
      <div>Überfällig</div>
      <div className="num">Offen</div>
      <div>{letzte}</div>
      <div />
    </div>
  );
}

function LetzteMahnung({ invoice }: { invoice: OverdueItem }) {
  const { lastDunning, importedDunning, waiting } = invoice;
  if (lastDunning) {
    return (
      <>
        <NewTabLink href={`/api/mahnung/${lastDunning.id}`}>{DUNNING_LEVELS[lastDunning.level as DunningLevel].label}</NewTabLink> vom{" "}
        {formatDate(lastDunning.date)}
        <div className="muted">{fristText(waiting, lastDunning.dueDate)}</div>
      </>
    );
  }
  if (!importedDunning) return <span className="muted">noch nicht gemahnt</span>;
  const stufe = fremdeStufe(importedDunning.source, importedDunning.sourceLevel);
  return (
    <>
      {importedDunning.fileId ? <NewTabLink href={`/api/archiv/mahnungsdatei/${importedDunning.fileId}`}>{stufe}</NewTabLink> : stufe} vom{" "}
      {formatDate(importedDunning.date)}
      {importedDunning.dueDate && <div className="muted">{fristText(waiting, importedDunning.dueDate)}</div>}
    </>
  );
}

export function MahnListe({
  items,
  today,
  mahnwesen,
  onHold,
}: {
  items: OverdueItem[];
  today: string;
  mahnwesen: boolean;
  onHold: (invoice: OverdueItem) => void;
}) {
  return (
    <div className="table">
      <Head letzte="Zuletzt" />
      {items.map((invoice) => (
        <Row
          key={invoice.id}
          invoice={invoice}
          today={today}
          last={<LetzteMahnung invoice={invoice} />}
          action={
            invoice.abgetreten ? (
              <span className="small muted">Forderung abgetreten</span>
            ) : mahnwesen ? (
              <>
                <Link to="/rechnungen/mahnwesen/$id" params={{ id: invoice.id }} className="btn btn-sm">
                  {DUNNING_LEVELS[invoice.nextLevel].label}
                </Link>
                <MoreActionsMenu
                  ghost
                  schwebend
                  label={`Weitere Aktionen zu ${invoice.number}`}
                  items={[{ key: "hold", label: "Nicht mahnen bis …", onSelect: () => onHold(invoice) }]}
                />
              </>
            ) : null
          }
        />
      ))}
    </div>
  );
}

/** Vom Mahnen ausgenommene Rechnungen mit Grund und Datum, ohne Mahnknopf (#4051) */
export function AusgenommenListe({
  items,
  today,
  mahnwesen,
  busy,
  onLift,
}: {
  items: OverdueItem[];
  today: string;
  mahnwesen: boolean;
  busy: boolean;
  onLift: (invoice: OverdueItem) => void;
}) {
  return (
    <section className="card" aria-labelledby="ausgenommen">
      <h2 id="ausgenommen">Vom Mahnen ausgenommen</h2>
      <div className="table">
        <Head letzte="Nicht mahnen bis" />
        {items.map((invoice) => (
          <Row
            key={invoice.id}
            invoice={invoice}
            today={today}
            last={
              <>
                <span className="dunning-until">nicht mahnen bis </span>
                {formatDate(invoice.hold!.until)}
                <div className="muted">{invoice.hold!.reason}</div>
              </>
            }
            action={
              mahnwesen ? (
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => onLift(invoice)}>
                  Aufheben<span className="visually-hidden">: {invoice.number} wieder mahnen</span>
                </button>
              ) : null
            }
          />
        ))}
      </div>
    </section>
  );
}
