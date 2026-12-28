import { finalAbschlaege, formatCurrency, KUNDENARTEN, TAX_TREATMENTS } from "@haben/core";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Fragment, useState } from "react";
import { Icon } from "../../../components/Icon.tsx";
import { AttachmentNames } from "../../../components/AttachmentNames.tsx";
import { InvoiceAttachments } from "../../../components/InvoiceAttachments.tsx";
import { QuoteChoices } from "../../../components/QuoteChoices.tsx";
import { QuotePlan } from "../../../components/QuotePlan.tsx";
import { QuoteStatus } from "../../../components/QuoteStatus.tsx";
import { QuoteHead } from "./-angebot-kopf.tsx";
import { focusOpenMail, isOpen, OPEN_MAIL_ID, ScheduledMailEntry } from "../../../components/ScheduledMail.tsx";
import { SendMailForm } from "../../../components/SendMail.tsx";
import { formatDate, formatDateTime } from "../../../lib/format.ts";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { type Notice, useAction } from "../../../lib/use-action.ts";
import { useBereichAktiv } from "../../../lib/use-bereich.ts";
import { copyQuoteFn, decideQuote, type getQuoteDetail, invoiceFromQuote, reviseQuoteFn } from "../../../server/functions/quotes.ts";
import { PdfVorschau } from "../../../components/PdfVorschau.tsx";
import { OutcomeStatus } from "../../../components/Status.tsx";
import { BillingCard } from "./-rechnungen-zum-angebot.tsx";
import { OrderConfirmationsCard } from "./-auftragsbestaetigungen.tsx";
import { DeliveryNotesCard } from "../../../components/DeliveryNotesCard.tsx";
import { NewTabLink } from "../../../components/NewTabLink.tsx";
import { RechnungLink, useVertrieb } from "../../../lib/use-rolle.tsx";

const OPEN_REMINDER_ID = "mail-nachfassen";

export type Detail = Awaited<ReturnType<typeof getQuoteDetail>>;

export function FinalQuote({ data }: { data: Detail }) {
  const { quote, invoice, billing } = data;
  /** Festgeschriebene, nicht stornierte Abschläge: erst dann ergibt eine Schlussrechnung Sinn */
  const canSchluss = finalAbschlaege(billing).length > 0;
  const router = useRouter();
  const navigate = useNavigate();
  const decide = useServerFn(decideQuote);
  const toInvoice = useServerFn(invoiceFromQuote);
  const copy = useServerFn(copyQuoteFn);
  const revise = useServerFn(reviseQuoteFn);
  const { busy, notice, run } = useAction();
  const schreiben = useBereichAktiv("rechnungserstellung");
  const lieferscheine = useBereichAktiv("/lieferscheine");
  // Kopf und Zahlungsplan bieten dieselben Rechnungen an (#4047). Rechnungen zu einer Auftragsbestätigung (#2828): Das
  // Angebot rechnet nicht mehr selbst ab, die Knöpfe fehlen
  const canBill = schreiben && quote.decision !== "abgelehnt" && !invoice && !quote.replacedBy && !data.confirmationInvoice;
  // Auswahl optionaler und alternativer Positionen; fest, sobald eine Rechnung zum Angebot festgeschrieben ist
  const hasChoices = data.lines.some((l) => l.kind !== null);
  const choicesLocked = billing.some((b) => b.status === "final" && !b.cancelled);
  const [chosen, setChosen] = useState<number[]>(data.choices);
  const choicesChanged = chosen.length !== data.choices.length || chosen.some((p) => !data.choices.includes(p));
  /** Auswahl, die mit Annahme und Rechnung gespeichert wird; null = unverändert lassen */
  const choices = hasChoices && !choicesLocked ? chosen : null;

  const setDecision = (decision: "angenommen" | "abgelehnt" | null) =>
    run(async () => {
      await decide({ data: { id: quote.id, decision, choices: decision === "angenommen" ? choices : null } });
      await router.invalidate();
    });

  const onInvoice = (variant: "abschlag" | "schluss" | null = null) =>
    run(async () => {
      const created = await toInvoice({ data: { id: quote.id, variant, choices } });
      await navigate({ to: "/rechnungen/$id", params: { id: created.id } });
    });

  const onPlanRow = (planRow: number) =>
    run(async () => {
      const created = await toInvoice({ data: { id: quote.id, variant: "abschlag", choices, planRow } });
      await navigate({ to: "/rechnungen/$id", params: { id: created.id } });
    });

  const onCopy = (revision: boolean) =>
    run(async () => {
      const created = await (revision ? revise : copy)({ data: quote.id });
      await navigate({ to: "/angebote/$id", params: { id: created.id } });
    });

  return (
    <>
      <QuoteHead data={data} busy={busy} onCopy={onCopy} />

      <NoticeBanner notice={notice} />

      <div className="grid-main">
        <PdfVorschau src={`/api/angebot/${quote.id}`} title={`PDF des Angebots ${quote.number}`} />
        <div className="stack">
          <AnswerCard data={data} canBill={canBill} canSchluss={canSchluss} busy={busy} setDecision={setDecision} onInvoice={onInvoice} />

          {hasChoices && (
            <>
              <QuoteChoices
                lines={data.lines.map((l) => ({ position: l.position, description: l.description, kind: l.kind, net: l.net }))}
                chosen={chosen}
                onChange={setChosen}
                locked={choicesLocked}
                currency={quote.currency}
              />
              {quote.decision === "angenommen" && !invoice && !choicesLocked && choicesChanged && (
                <div className="actions">
                  <button type="button" className="btn" onClick={() => void setDecision("angenommen")} disabled={busy}>
                    Auswahl speichern
                  </button>
                </div>
              )}
            </>
          )}

          {data.plan && (
            <QuotePlan
              plan={data.plan}
              currency={quote.currency}
              taxed={TAX_TREATMENTS[quote.taxTreatment].showsVat}
              canBill={canBill}
              canSchluss={canSchluss}
              busy={busy}
              onAbschlag={(row) => void onPlanRow(row)}
              onSchluss={() => void onInvoice("schluss")}
            />
          )}

          {billing.length > 0 && <BillingCard billing={billing} gross={quote.gross} currency={quote.currency} />}

          {data.orderConfirmations.length > 0 && <OrderConfirmationsCard confirmations={data.orderConfirmations} />}
          {data.orderConfirmations.length > 0 && (lieferscheine || data.deliveryNotes.length > 0) && <DeliveryNotesCard notes={data.deliveryNotes} />}

          <FactsCard quote={quote} />

          <InvoiceAttachments kind="angebot" ownerId={quote.id} attachments={data.attachments} editable={false} />

          <MailCard quote={quote} mails={data.mails} scheduledMail={data.scheduledMail} canRemind={data.canRemind} />

          <div className="banner banner-info">
            <Icon name="info" />
            <span>Angebote werden nicht gebucht. Als Handelsbrief bleibt das PDF unverändert und steht im Jahresarchiv.</span>
          </div>
        </div>
      </div>
    </>
  );
}

/** Angaben des festgeschriebenen Angebots */
function FactsCard({ quote }: { quote: Detail["quote"] }) {
  const { buyer } = quote;
  return (
    <section className="card" aria-labelledby="facts-heading">
      <h2 id="facts-heading">Angaben</h2>
      <dl className="facts">
        <dt>Kunde</dt>
        <dd>{buyer?.name ?? "–"}</dd>
        {buyer?.kundenart && (
          <>
            <dt>Kundenart</dt>
            <dd>{KUNDENARTEN[buyer.kundenart]}</dd>
          </>
        )}
        <dt>Angebotsdatum</dt>
        <dd>{formatDate(quote.issueDate)}</dd>
        <dt>Gültig bis</dt>
        <dd>{formatDate(quote.validUntil)}</dd>
        <dt>Netto</dt>
        <dd className="amount">{formatCurrency(quote.net, quote.currency)}</dd>
        <dt>Umsatzsteuer</dt>
        <dd className="amount">{formatCurrency(quote.tax, quote.currency)}</dd>
        <dt>Brutto</dt>
        <dd className="amount" style={{ fontWeight: 600 }}>
          {formatCurrency(quote.gross, quote.currency)}
        </dd>
        {quote.priceMode === "brutto" && (
          <>
            <dt>Preise</dt>
            <dd>brutto, inklusive Umsatzsteuer</dd>
          </>
        )}
        {/* Die Standardbehandlung wird nicht eigens genannt */}
        {quote.taxTreatment !== "regulaer" && (
          <>
            <dt>Besteuerung</dt>
            <dd>{TAX_TREATMENTS[quote.taxTreatment].kurz}</dd>
          </>
        )}
        <dt>Festgeschrieben</dt>
        <dd>{quote.lockedAt ? formatDateTime(quote.lockedAt) : "–"}</dd>
        {quote.decidedAt && (
          <>
            <dt>Antwort</dt>
            <dd>{formatDateTime(quote.decidedAt)}</dd>
          </>
        )}
      </dl>
    </section>
  );
}

/** Bisheriger Versand des Angebots, auch gescheiterter */
function MailLog({ mails }: Pick<Detail, "mails">) {
  if (mails.length === 0)
    return (
      <p className="small muted" style={{ margin: 0 }}>
        Noch nicht per E-Mail versendet.
      </p>
    );
  return mails.map((m) => (
    <div key={m.id} className="history-row">
      <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
        An {m.recipient}
        <span className="small muted" style={{ display: "block" }}>
          {formatDateTime(m.createdAt)}
          {!m.ok && ` · ${m.error}`}
        </span>
        <AttachmentNames names={m.attachments} />
      </div>
      <OutcomeStatus ok={m.ok}>{m.ok ? (m.kind === "nachfassen" ? "Nachgefasst" : "Gesendet") : "Fehlgeschlagen"}</OutcomeStatus>
    </div>
  ));
}

/** Versandhistorie und Formulare: das Angebot (erneut) senden oder nachfassen (#4052) */
function MailCard({ quote, mails, scheduledMail, canRemind }: Pick<Detail, "quote" | "mails" | "scheduledMail" | "canRemind">) {
  const router = useRouter();
  const [mailing, setMailing] = useState<"angebot" | "nachfassen" | null>(null);
  const [mailNotice, setMailNotice] = useState<Notice>(null);
  const open = (kind: "angebot" | "nachfassen") => {
    setMailNotice(null);
    setMailing(kind);
  };
  return (
    <section className="card" aria-labelledby="mail-heading">
      <h2 id="mail-heading">Per E-Mail</h2>
      <MailLog mails={mails} />
      <NoticeBanner notice={mailNotice} />
      {/* Beim Nachfassen bleibt er stehen: Es ist eine weitere E-Mail und ändert ihn nicht */}
      {scheduledMail && mailing !== "angebot" && (
        <ScheduledMailEntry
          kind="angebot"
          id={quote.id}
          scheduled={scheduledMail}
          readOnly={mailing !== null}
          onEdit={quote.replacedBy ? undefined : () => open("angebot")}
          onCancelled={setMailNotice}
        />
      )}
      {quote.replacedBy ? (
        // Nur die jüngste Fassung geht hinaus (#1570); der Server sperrt den Versand ebenso
        <p className="small muted" style={{ margin: 0 }}>
          {`Ersetzt durch ${quote.replacedBy}; gesendet wird die jüngste Revision.`}
        </p>
      ) : mailing ? (
        // Redact zählt die Zeilen des Protokolls darüber mit: ohne key entstünde das Formular nach einem Fehlversuch neu, das Getippte wäre weg
        <Fragment key="mail">
          {mailing === "nachfassen" && <h3>Nachfassen</h3>}
          <SendMailForm
            kind={mailing}
            id={quote.id}
            scheduled={mailing === "angebot" ? scheduledMail : null}
            onDone={async (message) => {
              // sync: erst der neue Stand, dann die Meldung; sonst rollt sie beim Neuladen wieder aus dem Bild
              await router.invalidate({ sync: true });
              setMailing(null);
              setMailNotice({ tone: "ok", text: message, fokus: true });
            }}
            onCancel={() => {
              setMailing(null);
              focusOpenMail(mailing === "nachfassen" ? OPEN_REMINDER_ID : OPEN_MAIL_ID);
            }}
          />
        </Fragment>
      ) : isOpen(scheduledMail) && !canRemind ? null : (
        <div className="actions">
          {!isOpen(scheduledMail) && (
            <button type="button" id={OPEN_MAIL_ID} className="btn" onClick={() => open("angebot")}>
              {mails.some((m) => m.ok) ? "Erneut senden" : "Angebot senden"}
            </button>
          )}
          {canRemind && (
            <button type="button" id={OPEN_REMINDER_ID} className="btn" onClick={() => open("nachfassen")}>
              Nachfassen
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** Antwort des Kunden: Status, zurücknehmen, Rechnung oder Belege aus der Annahme erstellen */
function AnswerCard({
  data,
  canBill,
  canSchluss,
  busy,
  setDecision,
  onInvoice,
}: {
  data: Detail;
  canBill: boolean;
  canSchluss: boolean;
  busy: boolean;
  setDecision: (decision: "angenommen" | "abgelehnt" | null) => void;
  onInvoice: (variant?: "abschlag" | "schluss" | null) => void;
}) {
  const { quote, invoice, listStatus } = data;
  const schreiben = useBereichAktiv("rechnungserstellung");
  const vertrieb = useVertrieb();
  const auftragsbestaetigungen = useBereichAktiv("/auftragsbestaetigungen") && !vertrieb;
  // Mit einem wirksamen Lieferschein bleibt die Antwort (#2479); stornierte und ersetzte halten sie nicht mehr (#2711)
  const geliefert = data.deliveryNotes.find((n) => n.status === "final" && !n.cancelled && !n.replacedBy);
  return (
    <section className="card" aria-labelledby="answer-heading">
      <h2 id="answer-heading">
        Antwort des Kunden <QuoteStatus inline quote={{ listStatus, validUntil: quote.validUntil }} />
      </h2>
      {quote.replacedBy ? (
        <p className="small muted" style={{ margin: 0 }}>
          {`Ersetzt durch ${quote.replacedBy}. Antwort und Rechnung gehören zur jüngsten Revision.`}
        </p>
      ) : invoice ? (
        <p style={{ margin: 0 }}>
          Abgerechnet mit{" "}
          <RechnungLink id={invoice.id} entwurf={!invoice.number}>
            {invoice.number ? `Rechnung ${invoice.number}` : "einem Rechnungsentwurf"}
          </RechnungLink>
          .
        </p>
      ) : (
        <>
          <p className="small muted" style={{ margin: 0 }}>
            {listStatus === "abgelaufen"
              ? `Das Angebot ist seit dem ${formatDate(quote.validUntil)} abgelaufen.${schreiben ? " Nimmt der Kunde trotzdem an, kannst du es weiter abrechnen." : ""}`
              : listStatus === "abgelehnt"
                ? "Als abgelehnt markiert."
                : schreiben
                  ? "Nimmt der Kunde an, entsteht aus dem Angebot ein Rechnungsentwurf mit denselben Positionen, den du vor dem Festschreiben noch anpassen kannst."
                  : "Halte hier die Antwort des Kunden fest."}
          </p>
          {geliefert && <p className="small muted" style={{ margin: 0 }}>{`Bleibt angenommen: Lieferschein ${geliefert.number} ist festgeschrieben.`}</p>}
          {schreiben && data.confirmationInvoice && (
            <p className="small muted" style={{ margin: 0 }}>
              {data.confirmationInvoice}
            </p>
          )}
          <div className="actions" style={{ flexWrap: "wrap" }}>
            {quote.decision !== null && !geliefert && (
              <button type="button" className="btn" onClick={() => void setDecision(null)} disabled={busy}>
                Antwort zurücknehmen
              </button>
            )}
            {canBill && (
              <>
                <button type="button" className="btn" onClick={() => void onInvoice("abschlag")} disabled={busy}>
                  Abschlagsrechnung erstellen
                </button>
                {canSchluss ? (
                  <button type="button" className="btn btn-primary" onClick={() => void onInvoice("schluss")} disabled={busy}>
                    Schlussrechnung erstellen
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary" onClick={() => void onInvoice()} disabled={busy}>
                    Rechnung erstellen
                  </button>
                )}
              </>
            )}
            {quote.decision === null && (
              <div className="actions" style={{ flexBasis: "100%", alignItems: "center", gap: 8 }}>
                <span className="small muted">Nur markieren:</span>
                <button type="button" className="btn btn-sm" onClick={() => void setDecision("angenommen")} disabled={busy}>
                  Angenommen
                </button>
                <button type="button" className="btn btn-sm btn-danger" onClick={() => void setDecision("abgelehnt")} disabled={busy}>
                  Abgelehnt
                </button>
              </div>
            )}
          </div>
        </>
      )}
      {quote.decision === "angenommen" && auftragsbestaetigungen && (
        <div className="actions" style={{ flexWrap: "wrap" }}>
          <NewTabLink className="btn btn-sm" href={`/api/dokument/auftragsbestaetigung/${quote.id}`}>
            Auftragsbestätigung (PDF)
          </NewTabLink>
          <Link className="btn btn-sm" to="/auftragsbestaetigungen/neu" search={{ angebot: quote.id }}>
            Bestätigung festschreiben
          </Link>
        </div>
      )}
    </section>
  );
}
