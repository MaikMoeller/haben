import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import { type Notice, useAction } from "../lib/use-action.ts";
import { useFokusNachSperre } from "../lib/use-fokus-nach-sperre.ts";
import { cancelPlannedMail } from "../server/functions/invoice-mail.ts";
import type { ScheduledMail, SeenMail } from "../server/modules/rechnungen/index.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { DatumFeld } from "./DatumFeld.tsx";
import { Field } from "./Field.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { Select } from "./Select.tsx";
import { OutcomeStatus, Status } from "./Status.tsx";

/** Tag und volle Stunde in Berliner Zeit */
export interface SendTime {
  date: string;
  hour: number;
}

const HOURS = Array.from({ length: 24 }, (_, hour) => ({ value: String(hour), label: `${hour} Uhr` }));

/** Mit HABEN_SCHEDULER=off stünde sonst „Geplant“ da, ohne dass etwas hinausgeht */
function SchedulerOffNote() {
  return (
    <div className="banner banner-warn" role="status">
      Dieser Server sendet geplante E-Mails nicht, seine Hintergrundjobs sind ausgeschaltet (HABEN_SCHEDULER=off). Sende die E-Mail sofort oder frag, wer Haben
      betreibt, ob ein anderer Server das übernimmt.
    </div>
  );
}

/** Termin im Versandformular (#4062). Erscheint er auf einen Klick, nimmt das Datum den Fokus */
export function SendTimeFields({
  time,
  onTime,
  error,
  focus,
  schedulerOff,
}: {
  time: SendTime;
  onTime: (time: SendTime) => void;
  error: string | undefined;
  focus: boolean;
  schedulerOff: boolean;
}) {
  const fields = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus) fields.current?.querySelector("input")?.focus();
  }, [focus]);
  return (
    <>
      <div className="form-row cols-2" ref={fields}>
        <Field label="Datum" error={error}>
          {(control) => <DatumFeld {...control} value={time.date} onChange={(date) => onTime({ ...time, date })} required />}
        </Field>
        <Field label="Uhrzeit (deutsche Zeit)">
          {(control) => <Select {...control} value={String(time.hour)} options={HOURS} onChange={(hour) => onTime({ ...time, hour: Number(hour) })} />}
        </Field>
      </div>
      {schedulerOff && <SchedulerOffNote />}
    </>
  );
}

/** Solange einer geplant, unterwegs oder gescheitert ist, ersetzt sein Eintrag den Knopf zum Senden */
export const isOpen = (scheduled: ScheduledMail | null): scheduled is ScheduledMail => scheduled !== null && scheduled.status !== "dropped";

/** Was die Seite gerade zeigt, für den Server: Ging der Eintrag inzwischen hinaus oder ist das ungeklärt, lehnt er ab, statt doppelt zu senden */
export const seenMail = (scheduled: ScheduledMail | null): SeenMail =>
  isOpen(scheduled) ? { id: scheduled.id, unresolved: scheduled.status === "unresolved" } : null;

/** Geplant wurde erst, nachdem die Seite geladen war: Dann zeigt ihn nur das Formular, und eine Warnung dazu stand nirgends */
export const seenInForm = (page: SeenMail, planned: { id: string } | null | undefined): SeenMail =>
  page ?? (planned ? { id: planned.id, unresolved: false } : null);

/** „Ungeklärt“ steht danach im Formular; wer von dort noch einmal sendet, weiß es */
export const seenAfterSend = (seen: SeenMail, result: { unresolved?: boolean }): SeenMail => (seen && result.unresolved ? { ...seen, unresolved: true } : seen);

/** Kennung des Knopfs, der das Versandformular öffnet: am geplanten Eintrag oder, ohne einen, darunter; es gibt immer nur einen */
export const OPEN_MAIL_ID = "open-mail-form";

/** Nach dem Schließen des Formulars kehrt der Fokus auf den Knopf zurück, der es geöffnet hat */
export const focusOpenMail = (id = OPEN_MAIL_ID) => requestAnimationFrame(() => document.getElementById(id)?.focus());

/** Lädt den Stand nach, solange die geplante E-Mail gerade hinausgeht */
function useReloadWhileSending(sending: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!sending) return;
    const timer = setInterval(() => void router.invalidate(), 2500);
    return () => clearInterval(timer);
  }, [sending, router]);
}

/** Was ein Klick zurücknimmt: den Termin oder nur die Meldung, dass die E-Mail nicht hinausging */
const WITHDRAW = {
  planned: {
    button: "Versand zurücknehmen",
    title: "Geplanten Versand zurücknehmen?",
    text: "Die E-Mail geht nicht hinaus. Geänderter Betreff und Text gehen verloren.",
    done: "Geplanter Versand zurückgenommen.",
  },
  unsent: {
    button: "Meldung verwerfen",
    title: "Meldung verwerfen?",
    text: "Sie steht dann auch nicht mehr unter „Zu erledigen“. Geänderter Betreff und Text gehen verloren.",
    done: "Meldung verworfen.",
  },
};

/** Geplanter Versand am Beleg (#4062): der Termin mit Ändern und Zurücknehmen oder warum er entfiel, scheiterte oder ungeklärt ist */
export function ScheduledMailEntry({
  kind,
  id,
  scheduled,
  readOnly = false,
  primary = false,
  onEdit,
  onCancelled,
}: {
  kind: "rechnung" | "angebot";
  id: string;
  scheduled: ScheduledMail;
  readOnly?: boolean;
  /** Erneut zu senden ist der nächste Schritt am Beleg */
  primary?: boolean;
  /** Fehlt, wenn sich das Dokument nicht mehr senden lässt */
  onEdit: (() => void) | undefined;
  onCancelled: (notice: Notice) => void;
}) {
  const router = useRouter();
  const cancel = useServerFn(cancelPlannedMail);
  const { busy, notice, run } = useAction();
  const [confirming, setConfirming] = useState(false);
  const { status, label, note, to } = scheduled;
  useFokusNachSperre(busy);
  useReloadWhileSending(status === "sending");
  if (status === "dropped") {
    return (
      <p className="small muted" style={{ margin: 0, overflowWrap: "anywhere" }}>
        Der für {label} geplante Versand ist entfallen: {note}
      </p>
    );
  }
  const unsent = status === "failed" || status === "unresolved";
  const withdraw = WITHDRAW[unsent ? "unsent" : "planned"];
  const onWithdraw = () =>
    run(async () => {
      await cancel({ data: { kind, id, seen: seenMail(scheduled) } });
      // sync: erst der neue Stand, dann die Meldung; sonst rollt sie beim Neuladen wieder aus dem Bild
      await router.invalidate({ sync: true });
      onCancelled({ tone: "ok", text: withdraw.done, fokus: true });
    });
  return (
    <>
      <div className="history-row">
        <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
          {unsent ? `Geplant war ${label}` : `Geplant für ${label}`}
          <span className="small muted" style={{ display: "block" }}>
            An {to}
            {unsent && ` · ${note}`}
          </span>
        </div>
        {status === "failed" && <OutcomeStatus ok={false}>Nicht gesendet</OutcomeStatus>}
        {status === "unresolved" && (
          <Status tone="warn" emphasis="urgent" inline>
            Ungeklärt
          </Status>
        )}
        {status === "sending" && (
          <Status tone="info" pulse inline>
            Wird gesendet
          </Status>
        )}
      </div>
      {status === "planned" && scheduled.schedulerOff && <SchedulerOffNote />}
      <NoticeBanner notice={notice} />
      {!readOnly && status !== "sending" && (
        <div className="actions">
          <button type="button" className="btn" disabled={busy} onClick={() => setConfirming(true)}>
            {withdraw.button}
          </button>
          {onEdit && (
            <button type="button" id={OPEN_MAIL_ID} className={unsent && primary ? "btn btn-primary" : "btn"} disabled={busy} onClick={onEdit}>
              {unsent ? "Neu senden" : "Ändern"}
            </button>
          )}
        </div>
      )}
      <ConfirmDialog
        open={confirming}
        title={withdraw.title}
        confirmLabel={withdraw.button}
        onConfirm={() => {
          setConfirming(false);
          void onWithdraw();
        }}
        onClose={() => setConfirming(false)}
      >
        <p>{withdraw.text}</p>
      </ConfirmDialog>
    </>
  );
}
