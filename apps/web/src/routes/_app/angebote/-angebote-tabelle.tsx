import { formatCurrency } from "@haben/core";
import { Link } from "@tanstack/react-router";
import { Icon } from "../../../components/Icon.tsx";
import type { ActionMenuItem } from "../../../components/MoreActionsMenu.tsx";
import { QuoteStatus } from "../../../components/QuoteStatus.tsx";
import { Status } from "../../../components/Status.tsx";
import { entwurfLoeschenPunkt, ZeilenAktionen } from "../../../components/ZeilenAktionen.tsx";
import { ORDER_STATUSES } from "../../../lib/auftraege.ts";
import { formatDate } from "../../../lib/format.ts";
import type { getQuotes } from "../../../server/functions/quotes.ts";

type Angebot = Awaited<ReturnType<typeof getQuotes>>[number];

/** Menü ⋯ eines eigenen Angebots: Öffnen, Kopieren und beim Entwurf „Entwurf löschen“ */
function angebotMenue(quote: { id: string; number: string | null }, duplizieren: () => void, loeschen: () => void): ActionMenuItem[] {
  return [
    { key: "open", label: quote.number ? "Öffnen" : "Entwurf öffnen", icon: "quote", href: `/angebote/${quote.id}` },
    { key: "duplicate", label: "Kopieren", icon: "plus", onSelect: duplizieren },
    ...(quote.number ? [] : [entwurfLoeschenPunkt(loeschen)]),
  ];
}

/** Zeilen der Angebotsliste: eigene mit Schnellaktionen, importierte als Link ins Archiv */
export function AngeboteTabelle({
  angebote,
  busy,
  onKopieren,
  onLoeschen,
}: {
  angebote: Angebot[];
  busy: boolean;
  onKopieren: (id: string) => void;
  onLoeschen: (entwurf: { id: string; customer: string }) => void;
}) {
  return (
    <div className="table">
      <div className="table-row head invoice-cols">
        <div>Nummer</div>
        <div>Kunde</div>
        <div>Gültig bis</div>
        <div className="num">Brutto</div>
        <div>Status</div>
      </div>
      {angebote.map((quote) =>
        quote.imported ? (
          <Link key={`import:${quote.id}`} to="/archiv/auftrag/$id" params={{ id: quote.id }} className="table-row invoice-cols">
            <div className="small">
              <div className="mono">{quote.number || "–"}</div>
              <div className="muted">{formatDate(quote.issueDate)}</div>
            </div>
            <div>{quote.customer || "–"}</div>
            <div className="muted small">{quote.validUntil ? formatDate(quote.validUntil) : "–"}</div>
            <div className="num">{quote.gross === null ? "–" : formatCurrency(quote.gross, quote.currency)}</div>
            <div>
              <Status detail="Importiert">{ORDER_STATUSES[quote.status] ?? quote.status}</Status>
            </div>
          </Link>
        ) : (
          <div key={quote.id} className="doc-wrap">
            <Link to="/angebote/$id" params={{ id: quote.id }} className="table-row invoice-cols">
              <div className="small">
                <div className="mono">{quote.number ?? "–"}</div>
                <div className="muted">{formatDate(quote.issueDate)}</div>
              </div>
              <div>{quote.customer}</div>
              <div className="muted small">{formatDate(quote.validUntil)}</div>
              <div className="num">{formatCurrency(quote.gross, quote.currency)}</div>
              <div>
                <QuoteStatus quote={quote} />
                {quote.mailed && (
                  <span className="small muted mail-mark" title="per E-Mail versendet">
                    <Icon name="mail" size={14} />
                    <span className="visually-hidden"> per E-Mail versendet</span>
                  </span>
                )}
              </div>
            </Link>
            <ZeilenAktionen
              name={`${quote.number ?? "Entwurf"}, ${quote.customer}`}
              pdfUrl={quote.number ? `/api/angebot/${quote.id}` : `/api/entwurf/angebot/${quote.id}`}
              teilen={quote.number ? [`/api/angebot/${quote.id}`] : undefined}
              busy={busy}
              items={angebotMenue(
                quote,
                () => onKopieren(quote.id),
                () => onLoeschen(quote),
              )}
            />
          </div>
        ),
      )}
    </div>
  );
}
