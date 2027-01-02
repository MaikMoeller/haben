import { formatQuantity } from "@haben/core";
import { Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAction } from "../lib/use-action.ts";
import { invoiceFromConfirmation } from "../server/functions/order-confirmations.ts";
import { MoreActionsMenu } from "./MoreActionsMenu.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { BillingStatus } from "./QuoteStatus.tsx";

interface Line {
  position: number;
  description: string;
  unit: string;
  confirmed: number;
  delivered: number;
  invoiced: number;
  invoicedInDrafts: number;
}

interface Invoice {
  id: string;
  number: string | null;
  status: "draft" | "final";
}

/** Noch zu berechnen je Position: bis zur bestätigten bzw. gelieferten Menge, abzüglich Rechnungen und Entwürfen */
const rest = (line: Line, upTo: number) => upTo - line.invoiced - line.invoicedInDrafts;

/**
 * Rechnungen zur Auftragsbestätigung (#2828): eine neue schlägt je Position vor, was noch nicht berechnet ist, wahlweise nur
 * das Gelieferte; die Mengen ändert man danach im Entwurf. Mehr berechnet als bestätigt ist ein Hinweis, keine Sperre.
 */
export function ConfirmationInvoicesCard({
  confirmationId,
  lines,
  invoices,
  canCreate,
  blocked,
  cancelled = false,
}: {
  confirmationId: string;
  lines: Line[];
  invoices: Invoice[];
  canCreate: boolean;
  /** Grund, warum hier keine Rechnung entsteht (das Angebot wird am Angebot abgerechnet); null = keiner */
  blocked: string | null;
  /** Nach dem Storno der Bestätigung (#4707) lässt sich nur noch Geliefertes berechnen */
  cancelled?: boolean;
}) {
  const navigate = useNavigate();
  const create = useServerFn(invoiceFromConfirmation);
  const { busy, notice, run } = useAction();
  const onCreate = (scope: "offen" | "geliefert") =>
    run(async () => {
      const invoice = await create({ data: { id: confirmationId, scope } });
      await navigate({ to: "/rechnungen/$id", params: { id: invoice.id } });
    });
  const delivered = lines.some((line) => rest(line, Math.min(line.delivered, line.confirmed)) > 0);
  const open = cancelled ? delivered : lines.some((line) => rest(line, line.confirmed) > 0);
  const limit = (line: Line) => (cancelled ? line.delivered : line.confirmed);
  const nothingDelivered = cancelled && lines.every((line) => line.delivered === 0);
  const over = lines.filter((line) => rest(line, limit(line)) < 0);
  return (
    <section className="card" aria-labelledby="invoices-heading">
      <h2 id="invoices-heading">Rechnungen</h2>
      <NoticeBanner notice={notice} />
      {over.map((line) => (
        <p key={line.position} className="banner">
          {line.description}: {formatQuantity(line.invoiced + line.invoicedInDrafts)} {line.unit} berechnet, aber nur {formatQuantity(limit(line))}{" "}
          {cancelled ? "geliefert" : "bestätigt"}.
        </p>
      ))}
      {invoices.length === 0 ? (
        <p className="small muted" style={{ margin: 0 }}>
          Noch keine Rechnung.{" "}
          {cancelled
            ? !nothingDelivered && "Eine neue übernimmt nur, was geliefert ist."
            : "Eine neue übernimmt die Positionen mit der Menge, die noch nicht berechnet ist."}
        </p>
      ) : (
        invoices.map((invoice) => (
          <div key={invoice.id} className="history-row">
            <Link to="/rechnungen/$id" params={{ id: invoice.id }}>
              {invoice.number ? `Rechnung ${invoice.number}` : "Rechnungsentwurf"}
            </Link>
            <BillingStatus cancelled={false} final={invoice.status === "final"} />
          </div>
        ))
      )}
      {/* Geht es nicht oder ist alles berechnet, fehlt der Knopf, und der Satz steht an seiner Stelle (DESIGN.md, Gesperrte Knöpfe) */}
      {canCreate &&
        (blocked ? (
          <p className="small muted">{blocked}</p>
        ) : open ? (
          <div className="actions">
            <div className={cancelled ? "split-btn-solo" : "split-btn"}>
              <button type="button" className="btn" onClick={() => void onCreate("offen")} disabled={busy}>
                Rechnung erstellen
              </button>
              {!cancelled && (
                <MoreActionsMenu
                  label="Weitere Arten der Rechnung"
                  icon="chevron-down"
                  items={[
                    {
                      key: "geliefert",
                      label: "Nur Geliefertes berechnen",
                      disabled: busy || !delivered,
                      hinweis: delivered ? undefined : "Nichts geliefert, das noch nicht berechnet ist",
                      onSelect: () => void onCreate("geliefert"),
                    },
                  ]}
                />
              )}
            </div>
          </div>
        ) : (
          <p className="small muted">
            {nothingDelivered
              ? "Es ist nichts geliefert, das sich berechnen lässt."
              : `${cancelled ? "Alles Gelieferte steht" : "Alle Positionen stehen"} schon auf Rechnungen.`}
          </p>
        ))}
    </section>
  );
}
