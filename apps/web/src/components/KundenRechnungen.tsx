import { formatEuro } from "@haben/core";
import { Link } from "@tanstack/react-router";
import { formatDate } from "../lib/format.ts";
import { invoiceTitle } from "../lib/invoice.ts";
import type { KundenZahl } from "../lib/kunden-auswahl.ts";
import type { KundenRechnung } from "../server/modules/auswertungen/index.ts";
import { tageText } from "./KundenRangliste.tsx";
import { ScrollTable } from "./ScrollTable.tsx";

const TITEL: Record<KundenZahl, string> = {
  umsatz: "Umsatz",
  vorjahr: "Umsatz im Vorjahreszeitraum",
  rechnungen: "Rechnungen",
  zahlung: "Bezahlte Rechnungen",
  mahnungen: "Gemahnte Rechnungen",
  ausgebucht: "Ausgebuchte Rechnungen",
};

/** Was die Rechnung zur gewählten Zahl beiträgt; bei Umsatz und Zahl der Rechnungen reicht der Betrag */
const BEITRAG: Partial<Record<KundenZahl, { titel: string; text: (r: KundenRechnung) => string }>> = {
  zahlung: {
    titel: "Bezahlt nach",
    text: (r) => (r.dauer ? `${tageText(r.dauer.tageBisZahlung)}, ${tageText(r.dauer.tageUeberFaelligkeit)} über Fälligkeit` : "–"),
  },
  mahnungen: { titel: "Mahnungen", text: (r) => String(r.mahnungen) },
  ausgebucht: { titel: "Ausgebucht", text: (r) => formatEuro(r.ausgebucht) },
};

/** Die Rechnungen hinter einer Zahl der Rangliste (#3181); `kunde` null heißt ohne Kontakt */
export function KundenRechnungen({
  kunde,
  zahl,
  zeitraumText,
  rechnungen,
}: {
  kunde: string | null;
  zahl: KundenZahl;
  zeitraumText: string;
  rechnungen: readonly KundenRechnung[];
}) {
  const beitrag = BEITRAG[zahl];
  return (
    <section className="card jump-target" id="details" aria-labelledby="details-titel">
      <h2 id="details-titel">
        {TITEL[zahl]} · {kunde ?? "Ohne Kontakt"} · {zeitraumText}
      </h2>
      {rechnungen.length === 0 ? (
        <p className="muted">Keine Rechnungen in diesem Zeitraum.</p>
      ) : (
        <ScrollTable className="report-table" aria-labelledby="details-titel">
          <thead>
            <tr>
              <th scope="col">Datum</th>
              <th scope="col">Rechnung</th>
              {beitrag && (
                <th scope="col" className="num">
                  {beitrag.titel}
                </th>
              )}
              <th scope="col" className="num">
                Netto
              </th>
            </tr>
          </thead>
          <tbody>
            {rechnungen.map((r) => (
              <tr key={r.id}>
                <td>{formatDate(r.issueDate)}</td>
                <td>
                  <Link to="/rechnungen/$id" params={{ id: r.id }}>
                    {invoiceTitle(r.kind, r.variant, r.documentType)} {r.number}
                  </Link>
                </td>
                {beitrag && <td className="num">{beitrag.text(r)}</td>}
                <td className="num">{formatEuro(r.netto)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colSpan={beitrag ? 3 : 2}>
                Summe
              </th>
              <td className="num">{formatEuro(rechnungen.reduce((s, r) => s + r.netto, 0))}</td>
            </tr>
          </tfoot>
        </ScrollTable>
      )}
    </section>
  );
}
