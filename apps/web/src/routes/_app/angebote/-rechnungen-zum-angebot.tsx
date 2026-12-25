import { finalAbschlaege as abschlaegeOf, formatCurrency } from "@haben/core";
import { BillingStatus } from "../../../components/QuoteStatus.tsx";
import { formatDate } from "../../../lib/format.ts";
import { RechnungLink } from "../../../lib/use-rolle.tsx";
import type { Detail } from "./-finales-angebot.tsx";

/** Rechnungen, die zu dem Angebot gehören, mit der Summe der Abschläge nach ihren Korrekturen */
export function BillingCard({ billing, gross, currency }: { billing: Detail["billing"]; gross: number; currency: string }) {
  const finalAbschlaege = abschlaegeOf(billing);
  return (
    <section className="card" aria-labelledby="billing-heading">
      <h2 id="billing-heading">Rechnungen zu diesem Angebot</h2>
      {billing.map((b) => (
        <div key={b.id} className="history-row">
          <span style={{ minWidth: 0 }}>
            <RechnungLink id={b.id} entwurf={b.status !== "final"}>
              {b.variant === "abschlag" ? "Abschlagsrechnung" : b.variant === "schluss" ? "Schlussrechnung" : "Rechnung"} {b.number ?? "(Entwurf)"}
            </RechnungLink>
            <span className="small muted" style={{ display: "block" }}>
              {formatDate(b.issueDate)} · <span className="amount">{formatCurrency(b.gross, currency)}</span>
              {b.status === "final" && !b.cancelled && b.rest !== b.gross && (
                <>
                  {" "}
                  · nach Korrektur <span className="amount">{formatCurrency(b.rest, currency)}</span>
                </>
              )}
            </span>
          </span>
          <BillingStatus cancelled={b.cancelled} final={b.status === "final"} />
        </div>
      ))}
      {finalAbschlaege.length > 0 && (
        <p className="small muted" style={{ margin: 0 }}>
          Abgerechnet in Abschlägen:{" "}
          {formatCurrency(
            finalAbschlaege.reduce((s, b) => s + b.rest, 0),
            currency,
          )}{" "}
          von {formatCurrency(gross, currency)}
        </p>
      )}
    </section>
  );
}
