import { tabTitel } from "../../../lib/tab-titel.ts";
import { deliveryStatus, formatCurrency } from "@haben/core";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { ConfirmationInvoicesCard } from "../../../components/ConfirmationInvoicesCard.tsx";
import { ConfirmationMailCard } from "../../../components/ConfirmationMailCard.tsx";
import { DeliveryNotesCard } from "../../../components/DeliveryNotesCard.tsx";
import { DeliveryStateCard } from "../../../components/DeliveryStateCard.tsx";
import { DeliveryStatus } from "../../../components/DeliveryStatus.tsx";
import { PdfVorschau } from "../../../components/PdfVorschau.tsx";
import { TeilenKnopf } from "../../../components/Teilen.tsx";
import { ARCHIVANGEBOT_REFERENZ } from "../../../lib/auftraege.ts";
import { formatDate } from "../../../lib/format.ts";
import { REFERENZ_ARTEN } from "../../../lib/referenzen.ts";
import { useBereichAktiv } from "../../../lib/use-bereich.ts";
import { getOrderConfirmationDetail } from "../../../server/functions/order-confirmations.ts";
import auswertungenStyles from "../../../styles/auswertungen.css?url";
import { BestaetigungStornieren } from "./-bestaetigung-stornieren.tsx";

/** Festgeschriebene Auftragsbestätigung mit ihren Lieferscheinen (#2479), Rechnungen (#2828) und E-Mails (#4386) */
export const Route = createFileRoute("/_app/auftragsbestaetigungen/$id")({
  loader: ({ params }) => getOrderConfirmationDetail({ data: params.id }),
  head: ({ loaderData }) => ({
    meta: [{ title: tabTitel(`Auftragsbestätigung ${loaderData?.confirmation.number ?? ""}`) }],
    links: [{ rel: "stylesheet", href: auswertungenStyles }],
  }),
  component: OrderConfirmationPage,
});

function OrderConfirmationPage() {
  const data = Route.useLoaderData();
  const { confirmation, references, deliveryNotes, lines, cancelled, invoices, blocked, mails, undelivered } = data;
  const schreiben = useBereichAktiv("rechnungserstellung");
  // Ausgeblendete Lieferscheine (Einstellungen › Bereiche) nehmen den Knopf mit; vorhandene bleiben sichtbar
  const lieferscheine = useBereichAktiv("/lieferscheine");
  const lieferstand = lieferscheine || deliveryNotes.length > 0;
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/auftragsbestaetigungen">Auftragsbestätigungen</Link> › Auftragsbestätigung
          </div>
          <div className="title-with-status">
            <h1>Auftragsbestätigung {confirmation.number}</h1>
            {(lieferstand || cancelled) && (
              <DeliveryStatus
                state={deliveryStatus(
                  lines.map((line) => ({ ordered: line.confirmed, delivered: line.delivered })),
                  cancelled !== null,
                )}
              />
            )}
          </div>
        </div>
        <div className="actions">
          <a className="btn" href={`/api/auftragsbestaetigung/${confirmation.id}?download`}>
            PDF herunterladen
          </a>
          <TeilenKnopf pfade={[`/api/auftragsbestaetigung/${confirmation.id}`]} />
        </div>
      </div>
      <div className="grid-main">
        <PdfVorschau src={`/api/auftragsbestaetigung/${confirmation.id}`} title={`PDF der Auftragsbestätigung ${confirmation.number}`} />
        <div className="stack">
          <section className="card" aria-labelledby="facts-heading">
            <h2 id="facts-heading">Angaben</h2>
            <dl className="facts facts-lang">
              <dt>Kunde</dt>
              <dd>{confirmation.customer}</dd>
              <dt>Datum</dt>
              <dd>{formatDate(confirmation.issueDate)}</dd>
              {confirmation.quoteId && (
                <>
                  <dt>Angebot</dt>
                  <dd>
                    <Link to="/angebote/$id" params={{ id: confirmation.quoteId }}>
                      Zum Angebot
                    </Link>
                  </dd>
                </>
              )}
              {confirmation.externalSource === ARCHIVANGEBOT_REFERENZ && confirmation.externalId && (
                <>
                  <dt>Angebot</dt>
                  <dd>
                    <Link to="/archiv/auftrag/$id" params={{ id: confirmation.externalId }}>
                      Zum importierten Angebot
                    </Link>
                  </dd>
                </>
              )}
              {REFERENZ_ARTEN.filter(({ feld }) => references[feld]).map(({ feld, kurz }) => (
                <Fragment key={feld}>
                  <dt>{kurz}</dt>
                  <dd>{references[feld]}</dd>
                </Fragment>
              ))}
              <dt>Brutto</dt>
              <dd className="amount">{formatCurrency(confirmation.gross, confirmation.currency)}</dd>
            </dl>
          </section>
          {lieferstand && (
            <DeliveryNotesCard
              notes={deliveryNotes}
              quelle={{ confirmationId: confirmation.id }}
              storniert={cancelled !== null}
              canCreate={schreiben && lieferscheine && !cancelled}
            />
          )}
          <ConfirmationInvoicesCard
            confirmationId={confirmation.id}
            lines={lines}
            invoices={invoices}
            canCreate={schreiben}
            blocked={blocked}
            cancelled={cancelled !== null}
          />
          <ConfirmationMailCard id={confirmation.id} mails={mails} undelivered={undelivered} />
          {(schreiben || cancelled) && <BestaetigungStornieren data={data} />}
        </div>
      </div>
      {/* Volle Breite: Neben dem PDF liefen lange Mengen und Einheiten aus der Karte */}
      {lieferstand && <DeliveryStateCard lines={lines} cancelled={cancelled !== null} />}
    </>
  );
}
