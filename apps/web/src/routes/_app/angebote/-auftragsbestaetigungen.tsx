import { Link } from "@tanstack/react-router";
import { formatDate } from "../../../lib/format.ts";
import type { Detail } from "./-finales-angebot.tsx";

/** Festgeschriebene Auftragsbestätigungen zum Angebot (#1572), wie die Rechnungen dazu; mehrere sind erlaubt.
 * Der Link führt auf ihre Seite mit PDF und Lieferscheinen (#2479). */
export function OrderConfirmationsCard({ confirmations }: { confirmations: Detail["orderConfirmations"] }) {
  return (
    <section className="card" aria-labelledby="confirmations-heading">
      <h2 id="confirmations-heading">Auftragsbestätigungen zu diesem Angebot</h2>
      {confirmations.map((confirmation) => (
        <div key={confirmation.id} className="history-row">
          <span style={{ minWidth: 0 }}>
            <Link to="/auftragsbestaetigungen/$id" params={{ id: confirmation.id }}>
              Auftragsbestätigung {confirmation.number}
            </Link>
            <span className="small muted" style={{ display: "block" }}>
              {formatDate(confirmation.issueDate)}
              {confirmation.cancelledOn && ` · Storno am ${formatDate(confirmation.cancelledOn)}`}
            </span>
          </span>
        </div>
      ))}
    </section>
  );
}
