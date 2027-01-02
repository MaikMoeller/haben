import { Link } from "@tanstack/react-router";
import { BillingStatus } from "../../../components/QuoteStatus.tsx";
import { entwurfLoeschenPunkt, ZeilenAktionen } from "../../../components/ZeilenAktionen.tsx";
import { formatDate } from "../../../lib/format.ts";
import type { getDeliveryNoteList } from "../../../server/functions/delivery-notes.ts";

type Zeile = Awaited<ReturnType<typeof getDeliveryNoteList>>["data"][number];

/** Zeilen der Liste mit Lieferdatum, Bezug und Status; einen Entwurf löscht das Menü ⋯ */
export function LieferscheineTabelle({ rows, onLoeschen }: { rows: Zeile[]; onLoeschen: (id: string) => void }) {
  return (
    <div className="table">
      <div className="table-row head invoice-cols">
        <div>Nummer</div>
        <div>Kunde</div>
        <div>Lieferdatum</div>
        <div>Bezug</div>
        <div>Status</div>
      </div>
      {rows.map((row) => (
        <div key={row.id} className="doc-wrap">
          <Link to="/lieferscheine/$id" params={{ id: row.id }} className="table-row invoice-cols">
            <div className="mono small">{row.number ?? "–"}</div>
            <div>
              {row.customer || <span className="muted">Ohne Empfänger</span>}
              {!row.number && row.replacesNumber && (
                <span className="small muted" style={{ display: "block" }}>
                  Korrektur zu {row.replacesNumber}
                </span>
              )}
            </div>
            <div className="muted small">{formatDate(row.deliveryDate)}</div>
            <div className="mono small muted">{row.confirmationNumber ?? row.invoiceNumber ?? "–"}</div>
            <div>
              <BillingStatus cancelled={row.cancelled !== null} replaced={row.replacedBy !== null} final={row.status === "final"} />
            </div>
          </Link>
          <ZeilenAktionen
            name={`${row.number ?? "Entwurf"}, ${row.customer || "Ohne Empfänger"}`}
            pdfUrl={row.status === "final" ? `/api/dokument/lieferschein/${row.id}` : undefined}
            teilen={row.status === "final" ? [`/api/dokument/lieferschein/${row.id}`] : undefined}
            items={[
              {
                key: "open",
                label: row.status === "final" ? "Öffnen" : "Entwurf öffnen",
                icon: "delivery-note",
                href: `/lieferscheine/${row.id}`,
              },
              ...(row.status === "draft" ? [entwurfLoeschenPunkt(() => onLoeschen(row.id))] : []),
            ]}
          />
        </div>
      ))}
    </div>
  );
}
