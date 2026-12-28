import { formatCurrency } from "@haben/core";
import { Link, createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { MailVerlauf } from "../../../components/MailVerlauf.tsx";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { PdfVorschau } from "../../../components/PdfVorschau.tsx";
import { SendMailForm } from "../../../components/SendMail.tsx";
import { Status } from "../../../components/Status.tsx";
import { TrimmedList } from "../../../components/TrimmedList.tsx";
import { daysUntil, formatDate, relativeDays } from "../../../lib/format.ts";
import { invoiceTitle } from "../../../lib/invoice.ts";
import { tabTitel } from "../../../lib/tab-titel.ts";
import type { Notice } from "../../../lib/use-action.ts";
import { getOffeneRechnungen } from "../../../server/functions/offene-rechnungen.ts";

/*
 * Übersicht offener Rechnungen eines Kunden (#4060): das Blatt ansehen, herunterladen und per E-Mail schicken. Eine Auskunft;
 * Mahnstufe, Buchungen und Rechnungen ändern sich nicht.
 */
export const Route = createFileRoute("/_app/kontakte/$id_/offene-rechnungen")({
  loader: ({ params }) => getOffeneRechnungen({ data: params.id }),
  head: ({ loaderData }) => ({ meta: [{ title: tabTitel(`Offene Rechnungen ${loaderData?.contact.name ?? ""}`.trim()) }] }),
  component: OffeneRechnungenPage,
});

type Uebersicht = Awaited<ReturnType<typeof getOffeneRechnungen>>;

function OffeneRechnungenPage() {
  const data = Route.useLoaderData();
  const { contact, rechnungen, mails } = data;
  const pdf = `/api/offene-rechnungen/${contact.id}`;
  // Ohne offene Rechnung (inzwischen bezahlt, alter Link) gibt es kein Blatt, das Protokoll bleibt
  const offen = rechnungen.some((r) => r.kind === "rechnung" && r.open > 0);
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/kontakte">Kontakte</Link> ›{" "}
            <Link to="/kontakte/$id" params={{ id: contact.id }}>
              {contact.name}
            </Link>
          </div>
          <h1>Offene Rechnungen</h1>
        </div>
        {offen && (
          <div className="actions">
            <a className="btn" href={`${pdf}?download`}>
              Herunterladen
            </a>
          </div>
        )}
      </div>
      {offen ? (
        <div className="grid-main">
          <PdfVorschau src={pdf} title={`Übersicht offener Rechnungen von ${contact.name}`} />
          <div className="stack">
            <OffenKarte data={data} />
            <VersandKarte contactId={contact.id} mails={mails} />
          </div>
        </div>
      ) : (
        <section className="card" aria-label="Offene Rechnungen">
          <p style={{ margin: 0 }}>
            Für {contact.name} ist keine Rechnung offen.{" "}
            <Link to="/kontakte/$id" params={{ id: contact.id }}>
              Zum Kontakt
            </Link>
          </p>
          {mails.length > 0 && <MailVerlauf mails={mails} titel={() => "Übersicht"} />}
        </section>
      )}
    </>
  );
}

/** Unter der Bezeichnung: Fälligkeit oder Bezug, dazu dieselben Hinweise wie auf dem Blatt */
function Zeilenangaben({ zeile: r }: { zeile: Uebersicht["rechnungen"][number] }) {
  return (
    <>
      {r.ueberfaellig ? (
        <div className="small">
          <Status tone="warn" emphasis="urgent" inline detail={relativeDays(daysUntil(r.dueDate))}>
            Überfällig
          </Status>
        </div>
      ) : (
        r.kind === "rechnung" && (
          <span className="small muted" style={{ display: "block" }}>
            fällig {formatDate(r.dueDate)}
          </span>
        )
      )}
      {r.hinweise.map((hinweis) => (
        <span key={hinweis} className="small muted" style={{ display: "block" }}>
          {hinweis}
        </span>
      ))}
    </>
  );
}

/** Was im Blatt steht; am Handy zeigt die Seite das PDF nicht, dann ist das die Vorschau */
function OffenKarte({ data: { rechnungen, summen } }: { data: Uebersicht }) {
  return (
    <section className="card" aria-labelledby="offen-heading">
      <h2 id="offen-heading">Offen</h2>
      <TrimmedList
        items={rechnungen}
        noun="Rechnungen"
        title="Offene Rechnungen"
        renderItem={(r) => (
          <div key={r.id} className="history-row">
            <div style={{ flex: "1 1 160px", minWidth: 0, overflowWrap: "anywhere" }}>
              <Link to="/rechnungen/$id" params={{ id: r.id }}>
                {invoiceTitle(r.kind, r.variant, r.documentType)} {r.number}
              </Link>
              <Zeilenangaben zeile={r} />
            </div>
            <span className="amount">{formatCurrency(r.open, r.currency)}</span>
          </div>
        )}
      />
      {summen.map(({ waehrung, offen }) => (
        <div key={waehrung} className="history-row" style={{ fontWeight: 600 }}>
          <span>{summen.length > 1 ? `Summe in ${waehrung}` : "Summe"}</span>
          <span className="amount">{formatCurrency(offen, waehrung)}</span>
        </div>
      ))}
      {rechnungen.some((r) => r.umgerechnet) && (
        <div className="banner banner-warn">
          Der Rest in Fremdwährung ist nach einer Teilzahlung zum Kurs der Rechnung umgerechnet, die Bank bucht zum Tageskurs. Prüf ihn vor dem Senden gegen die
          Zahlung deines Kunden.
        </div>
      )}
    </section>
  );
}

/** Versand mit Protokoll. Das Formular steht gleich da: Dafür öffnet man die Seite */
function VersandKarte({ contactId, mails }: { contactId: string; mails: Uebersicht["mails"] }) {
  const router = useRouter();
  const [notice, setNotice] = useState<Notice>(null);
  const [erneut, setErneut] = useState(false);
  return (
    <section className="card" aria-labelledby="mail-heading">
      <h2 id="mail-heading">Per E-Mail</h2>
      <p className="small muted" style={{ margin: 0 }}>
        Der Kunde bekommt eine Auskunft. Mahnstufe, Buchungen und Rechnungen ändern sich nicht.
      </p>
      <MailVerlauf mails={mails} titel={() => "Übersicht"} />
      {notice ? (
        <>
          <NoticeBanner notice={notice} />
          <div className="actions">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setNotice(null);
                setErneut(true);
              }}
            >
              Erneut senden
            </button>
          </div>
        </>
      ) : (
        <SendMailForm
          kind="uebersicht"
          id={contactId}
          fokus={erneut}
          onDone={(text) => {
            // Das Formular samt Knopf verschwindet: Der Fokus geht auf die Meldung
            setNotice({ tone: "ok", text, fokus: true });
            void router.invalidate();
          }}
        />
      )}
    </section>
  );
}
