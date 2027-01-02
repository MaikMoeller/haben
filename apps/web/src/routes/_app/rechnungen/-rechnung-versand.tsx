import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { MailVerlauf } from "../../../components/MailVerlauf.tsx";
import { MoreActionsMenu } from "../../../components/MoreActionsMenu.tsx";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { isOpen, OPEN_MAIL_ID, ScheduledMailEntry } from "../../../components/ScheduledMail.tsx";
import { SendMailForm } from "../../../components/SendMail.tsx";
import { UndeliveredMails } from "../../../components/UndeliveredMails.tsx";
import { VersendetDialog } from "../../../components/VersendetDialog.tsx";
import { type Notice, useAction } from "../../../lib/use-action.ts";
import { useFokusNachSperre } from "../../../lib/use-fokus-nach-sperre.ts";
import { versandwegText } from "../../../lib/versandweg.ts";
import { unmarkDispatchedFn } from "../../../server/functions/invoice-mail.ts";
import { type Detail, markierbar, titleOf, versendet } from "./-rechnung-daten.ts";

/** Von Hand als versendet markiert (#4488), mit dem Weg zurück */
function Markierung({ data, inhaber, onNotice }: { data: Detail; inhaber: boolean; onNotice: (notice: Notice) => void }) {
  const { invoice, manualDispatch } = data;
  const router = useRouter();
  const unmark = useServerFn(unmarkDispatchedFn);
  const { busy, notice, run } = useAction();
  useFokusNachSperre(busy);
  if (!manualDispatch) return null;
  const aufheben = () =>
    run(async () => {
      await unmark({ data: invoice.id });
      // sync: erst der neue Stand, dann die Meldung; sonst rollt sie beim Neuladen wieder aus dem Bild
      await router.invalidate({ sync: true });
      onNotice({ tone: "ok", text: "Die Markierung ist aufgehoben.", fokus: true });
    });
  return (
    <>
      <div className="history-row">
        <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
          {titleOf(invoice)} {versandwegText(manualDispatch)}
          <span className="small muted" style={{ display: "block" }}>
            Als versendet markiert{manualDispatch.note && ` · ${manualDispatch.note}`}
          </span>
        </div>
        {inhaber && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void aufheben()}>
            Markierung aufheben
          </button>
        )}
      </div>
      <NoticeBanner notice={notice} />
    </>
  );
}

/** „Rechnung senden“; wo sich die Rechnung markieren lässt (markierbar), hinter dem Pfeil „Als versendet markieren …“ (#4488) */
function SendenKnopf({ data, primaer, onSend, onNotice }: { data: Detail; primaer: boolean; onSend: () => void; onNotice: (notice: Notice) => void }) {
  const { invoice } = data;
  const [markieren, setMarkieren] = useState(false);
  const titel = titleOf(invoice);
  const senden = (
    <button type="button" id={OPEN_MAIL_ID} className={primaer ? "btn btn-primary" : "btn"} onClick={onSend}>
      {versendet(data.mails) || data.manualDispatch ? "Erneut senden" : `${titel} senden`}
    </button>
  );
  if (!markierbar(data)) return <div className="actions">{senden}</div>;
  return (
    <div className="actions">
      <div className="split-btn">
        {senden}
        <MoreActionsMenu
          label="Anders versendet"
          icon="chevron-down"
          primary={primaer}
          schwebend
          items={[{ key: "markieren", label: "Als versendet markieren …", onSelect: () => setMarkieren(true) }]}
        />
      </div>
      {markieren && (
        <VersendetDialog
          invoiceId={invoice.id}
          titel={`${titel} ${invoice.number}`}
          onClose={() => setMarkieren(false)}
          onDone={(text) => onNotice({ tone: "ok", text, fokus: true })}
        />
      )}
    </div>
  );
}

/** Versand der Rechnung und das Protokoll dazu; „Rechnung senden“ ist die Hauptaktion, solange das der nächste Schritt ist */
export function VersandKarte({
  data,
  inhaber,
  primaer,
  formOffen,
  notice,
  onSend,
  onDone,
  onCancel,
  onNotice,
}: {
  data: Detail;
  inhaber: boolean;
  primaer: boolean;
  formOffen: boolean;
  notice: Notice;
  onSend: () => void;
  onDone: (message: string) => void;
  onCancel: () => void;
  onNotice: (notice: Notice) => void;
}) {
  const { invoice, scheduledMail } = data;
  const titel = (m: { kind: string }) => (m.kind === "rechnung" ? titleOf(invoice) : m.kind === "mahnung" ? "Mahnung" : "Ratenzahlung");
  return (
    <section className="card" aria-labelledby="mail-heading">
      <h2 id="mail-heading">Versand</h2>
      <UndeliveredMails kind="rechnung" id={invoice.id} mails={data.undelivered} titel={titel} readOnly={!inhaber} onDismissed={onNotice} />
      <Markierung data={data} inhaber={inhaber} onNotice={onNotice} />
      {(data.mails.length > 0 || !data.manualDispatch) && <MailVerlauf mails={data.mails} titel={titel} />}
      <NoticeBanner notice={notice} />
      {scheduledMail && !formOffen && (
        <ScheduledMailEntry
          kind="rechnung"
          id={invoice.id}
          scheduled={scheduledMail}
          readOnly={!inhaber}
          primary={primaer}
          onEdit={onSend}
          onCancelled={onNotice}
        />
      )}
      {!inhaber ? null : formOffen ? (
        <SendMailForm
          // Redact zählt die Zeilen des Protokolls darüber mit: ohne key entstünde das Formular nach einem Fehlversuch neu, das Getippte wäre weg
          key="mail"
          kind="rechnung"
          art={invoice.documentType}
          id={invoice.id}
          scheduled={scheduledMail}
          onDone={onDone}
          onCancel={isOpen(scheduledMail) ? onCancel : undefined}
        />
      ) : isOpen(scheduledMail) || data.uebernahme?.zurueckgenommen ? null : (
        <SendenKnopf data={data} primaer={primaer} onSend={onSend} onNotice={onNotice} />
      )}
    </section>
  );
}
