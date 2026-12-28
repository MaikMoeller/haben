import { type Belegart, belegartWorte, sendTimeProblem } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage } from "../lib/format.ts";
import { uploadInvoiceAttachments } from "../server/functions/invoice-attachments.ts";
import { getMailDraft, getScheduleDraft, planDocumentMail, sendDocumentMail } from "../server/functions/invoice-mail.ts";
import { getAuthState } from "../server/functions/setup.ts";
import { useFokusNachSperre } from "../lib/use-fokus-nach-sperre.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import type { ScheduledMail, SeenMail } from "../server/modules/rechnungen/index.ts";
import { AttachmentNames } from "./AttachmentNames.tsx";
import { Field } from "./Field.tsx";
import { type SendTime, SendTimeFields, seenAfterSend, seenInForm, seenMail } from "./ScheduledMail.tsx";
import { EmpfaengerFeld } from "./SendMailEmpfaenger.tsx";
import { FormUnavailable } from "./SendMailUnavailable.tsx";
import { ZusatzAnhaenge, uploadPendingAttachments } from "./SendMailAttachments.tsx";
import { TemplateChoice } from "./SendMailTemplate.tsx";

/** Was sich per E-Mail senden lässt; „nachfassen“ ist das Angebot mit eigener Vorlage (#4052), „uebersicht“ sind die offenen Rechnungen eines Kunden, „ratenzahlung“ die Vereinbarung über Raten (#4065) */
type MailKind = Parameters<typeof getMailDraft>[0]["data"]["kind"];
type Draft = Awaited<ReturnType<typeof getMailDraft>>;

/** Planen lassen sich nur Rechnung und Angebot (#4062) */
const isPlannable = (kind: MailKind) => kind === "rechnung" || kind === "angebot";

/** Zusätzliche Anhänge zur Auswahl gibt es bei Rechnung (#272), Angebot (#415) und der Übersicht offener Rechnungen (#4060) */
function extraAttachmentsOf(draft: Draft): { id: string; filename: string }[] {
  return "extraAttachments" in draft ? (draft.extraAttachments as { id: string; filename: string }[]) : [];
}

/** Hält Entwurf, Felder und lokal ausgewählte Anhänge des Versandformulars zusammen */
function useMailFormState(kind: MailKind, id: string) {
  const load = useServerFn(getMailDraft);
  const loadSchedule = useServerFn(getScheduleDraft);
  const upload = useServerFn(uploadInvoiceAttachments);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [schedule, setSchedule] = useState<Awaited<ReturnType<typeof getScheduleDraft>> | null>(null);
  /** Gewählter Termin (#4062); null heißt jetzt senden */
  const [sendTime, setSendTime] = useState<SendTime | null>(null);
  const [timeClicked, setTimeClicked] = useState(false);
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [copyToMe, setCopyToMe] = useState(true);
  const [ansprechpartnerCopy, setAnsprechpartnerCopy] = useState(false);
  const [attachmentIds, setAttachmentIds] = useState<string[]>([]);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadedKey = useRef<string | null>(null);

  useEffect(() => {
    const key = `${kind}:${id}`;
    if (loadedKey.current === key) return;
    let active = true;
    Promise.all([load({ data: { kind, id } }), isPlannable(kind) ? loadSchedule({ data: { kind, id } }) : null])
      .then(([d, s]) => {
        if (!active) return;
        loadedKey.current = key;
        const planned = s?.planned;
        const extra = extraAttachmentsOf(d).map((a) => a.id);
        setDraft(d);
        setSchedule(s);
        setTo(planned?.to ?? d.to);
        setSubject(planned?.subject ?? d.subject);
        setBody(planned?.body ?? d.body);
        // Die Rechnungen hat der Kunde schon; zur Übersicht gehen sie nur auf Wunsch mit
        const vorgewaehlt = kind === "uebersicht" ? [] : extra;
        setAttachmentIds(planned ? extra.filter((a) => planned.attachmentIds.includes(a)) : vorgewaehlt);
        if (!planned) return;
        setCopyToMe(planned.copyToMe);
        setAnsprechpartnerCopy(planned.ansprechpartnerCopy);
        setSendTime(planned.time);
      })
      .catch((e: unknown) => active && setLoadError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [load, loadSchedule, kind, id]);

  async function prepareAttachmentIds(): Promise<{ ids: string[]; error: string | null }> {
    if (kind !== "rechnung" || pendingFiles.length === 0) return { ids: attachmentIds, error: null };
    const { uploadedIds, addedRows, failedFiles, errors } = await uploadPendingAttachments(upload, id, pendingFiles);
    const nextIds = addedRows.length > 0 ? [...new Set([...attachmentIds, ...uploadedIds])] : attachmentIds;
    if (addedRows.length > 0) {
      setDraft((prev) => {
        if (!prev || !("extraAttachments" in prev)) return prev;
        const existing = extraAttachmentsOf(prev);
        const seen = new Set(existing.map((a) => a.id));
        return { ...prev, extraAttachments: [...existing, ...addedRows.filter((a) => !seen.has(a.id))] } as Draft;
      });
      setAttachmentIds(nextIds);
    }
    setPendingFiles(failedFiles);
    return { ids: nextIds, error: errors.length > 0 ? errors.join(" ") : null };
  }

  return {
    draft,
    schedule,
    sendTime,
    setSendTime,
    timeClicked,
    setTimeClicked,
    loadError,
    to,
    setTo,
    subject,
    setSubject,
    body,
    setBody,
    copyToMe,
    setCopyToMe,
    ansprechpartnerCopy,
    setAnsprechpartnerCopy,
    attachmentIds,
    setAttachmentIds,
    pendingFiles,
    setPendingFiles,
    prepareAttachmentIds,
  };
}

/** Mahnung und Ratenzahlung haben keine Anhänge zur Auswahl; die Übersicht nennt den angezeigten Stand, damit nur geht, was man gesehen hat */
function versandDaten(kind: MailKind, id: string, state: ReturnType<typeof useMailFormState>, attachmentIds: string[], seen: SeenMail) {
  const { to, subject, body, copyToMe, ansprechpartnerCopy, draft } = state;
  const mail = { to, subject, body, copyToMe, ansprechpartnerCopy };
  if (kind === "mahnung" || kind === "ratenzahlung") return { kind, id, mail };
  if (kind === "uebersicht") return { kind, id, mail: { ...mail, attachmentIds, stand: draft && "stand" in draft ? draft.stand : "" } };
  return { kind, id, mail: { ...mail, attachmentIds }, seen };
}

/** Schließt das Formular; bis der neue Stand geladen ist, bleiben die Knöpfe gesperrt */
type OnDone = (message: string) => void | Promise<void>;

/** Prüft und sendet das Formular, oder plant den Versand, wenn ein Termin gewählt ist */
export function useMailSubmit(kind: MailKind, id: string, state: ReturnType<typeof useMailFormState>, scheduled: ScheduledMail | null, onDone: OnDone) {
  const router = useRouter();
  const loadUser = useServerFn(getAuthState);
  const send = useServerFn(sendDocumentMail);
  const plan = useServerFn(planDocumentMail);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Der Stand beim Öffnen: Lädt die Seite im Hintergrund nach, hat ihn hier noch niemand gesehen
  const [seenOnPage, setSeen] = useState(() => seenMail(scheduled));
  const seen = seenInForm(seenOnPage, state.schedule?.planned);
  useFokusNachSperre(busy);
  const { sendTime } = state;
  const {
    form,
    error: fehler,
    check,
  } = useSubmitCheck({
    to: state.to.trim() === "" ? "Trag die E-Mail-Adresse ein." : null,
    subject: state.subject.trim() === "" ? "Trag einen Betreff ein." : null,
    body: state.body.trim() === "" ? "Trag den Text der E-Mail ein." : null,
    date: sendTime && (sendTime.date === "" ? "Trag das Datum ein." : sendTimeProblem(sendTime.date, sendTime.hour, new Date())),
  });

  /** Was schiefging, oder null; dann hat `onDone` das Formular geschlossen */
  async function submit(): Promise<string | null> {
    const prepared = await state.prepareAttachmentIds();
    if (prepared.error) return prepared.error;
    const data = versandDaten(kind, id, state, prepared.ids, seen);
    if (sendTime && isPlannable(data.kind)) {
      await plan({ data: { ...data, kind: data.kind, ...sendTime } });
      await onDone("Versand geplant.");
      return null;
    }
    const result = await send({ data });
    if (!result.ok) {
      setSeen(seenAfterSend(seen, result));
      return `${result.unresolved ? "Ungeklärt" : "Nicht gesendet"}: ${result.error}`;
    }
    await onDone(`An ${state.to} gesendet.`);
    return null;
  }

  /** Lädt die Seite nur neu, wenn der Server antwortet und die Sitzung gilt; sonst träte eine andere Seite an die Stelle des Formulars */
  async function reload() {
    const auth = await loadUser().catch(() => null);
    if (auth?.user) await router.invalidate({ sync: true }).catch(() => null);
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!check()) return;
    setBusy(true);
    setSubmitError(null);
    const problem = await submit().catch(errorMessage);
    // Auch was scheitert, steht im Protokoll und kann den geplanten Versand geändert haben; erst nach dem Neuladen freigeben, sonst trifft „Abbrechen“ den alten Knopf
    if (problem) await reload();
    setSubmitError(problem);
    setBusy(false);
  }

  return { form, fehler, busy, error: submitError ?? state.loadError, onSubmit };
}

/** Name des Formulars für Screenreader */
function formName(kind: MailKind, art?: Belegart): string {
  if (kind === "nachfassen") return "Zum Angebot nachfassen";
  return `${{ rechnung: belegartWorte(art).wort, mahnung: "Mahnung", angebot: "Angebot", uebersicht: "Offene Rechnungen", ratenzahlung: "Ratenzahlung" }[kind]} per E-Mail senden`;
}

/**
 * Formular zum Versand einer Rechnung, Mahnung, eines Angebots, der Übersicht offener Rechnungen oder der Vereinbarung über Raten per
 * E-Mail. Empfänger, Betreff und Text kommen aus der Vorlage und lassen sich vor dem Senden ändern. Gibt es mehrere Vorlagen für
 * Art und Sprache (#2501), wählt man darunter.
 */
export function SendMailForm({
  kind,
  art,
  id,
  fokus = true,
  scheduled = null,
  onDone,
  onCancel,
}: {
  kind: MailKind;
  /** Belegart der Rechnung (#3744) */
  art?: Belegart;
  /** Beleg, bei der Übersicht der Kontakt */
  id: string;
  /** false, wenn das Formular schon beim Öffnen der Seite dasteht und keinen Knopf ablöst */
  fokus?: boolean;
  /** Geplanter Versand, den die Seite zeigt (#4062) */
  scheduled?: ScheduledMail | null;
  onDone: OnDone;
  /** Schließt das Formular, ohne zu senden oder einen geplanten Versand zu ändern; ohne Angabe kein Knopf */
  onCancel?: () => void;
}) {
  const state = useMailFormState(kind, id);
  const { form, fehler, busy, error, onSubmit } = useMailSubmit(kind, id, state, scheduled, onDone);

  if (!state.draft?.configured) return <FormUnavailable loading={!state.draft} error={error} onCancel={onCancel} />;

  return (
    <form ref={form} className="stack" style={{ gap: 10 }} onSubmit={onSubmit} noValidate aria-label={formName(kind, art)}>
      {state.draft.absender && (
        <p className="small muted" style={{ margin: 0, overflowWrap: "anywhere" }}>
          Absender: {state.draft.absender}
        </p>
      )}
      <EmpfaengerFeld
        to={state.to}
        onTo={state.setTo}
        quelle={state.draft.empfaengerQuelle}
        vorbelegt={Boolean(state.draft.to)}
        fokus={fokus}
        error={fehler("to")}
      />
      <TemplateChoice choices={state.draft.templates} subject={state.subject} body={state.body} setSubject={state.setSubject} setBody={state.setBody} />
      <Field label="Betreff" error={fehler("subject")}>
        {(control) => <input {...control} value={state.subject} onChange={(e) => state.setSubject(e.target.value)} required />}
      </Field>
      <Field label="Text" error={fehler("body")}>
        {(control) => <textarea {...control} value={state.body} onChange={(e) => state.setBody(e.target.value)} rows={8} required />}
      </Field>
      <SignaturVorschau text={state.draft.signature} teile={state.draft.signaturTeile} />
      <AttachmentNames names={state.draft.attachments} />
      <ZusatzAnhaenge
        art={art}
        titel={kind === "uebersicht" ? "Rechnungen mitsenden" : undefined}
        anhaenge={extraAttachmentsOf(state.draft)}
        gewaehlt={state.attachmentIds}
        onGewaehlt={state.setAttachmentIds}
        canAdd={kind === "rechnung"}
        pendingFiles={state.pendingFiles}
        onAddFiles={(files) =>
          state.setPendingFiles((prev) => {
            const seen = new Set(prev.map((f) => `${f.name}:${f.size}:${f.lastModified}`));
            const fresh = files.filter((f) => !seen.has(`${f.name}:${f.size}:${f.lastModified}`));
            return [...prev, ...fresh];
          })
        }
        onRemovePending={(index) => state.setPendingFiles((prev) => prev.filter((_, i) => i !== index))}
        busy={busy}
        planned={state.sendTime !== null}
      />
      <KopieWahl
        ansprechpartnerEmail={"ansprechpartnerEmail" in state.draft ? state.draft.ansprechpartnerEmail : ""}
        ansprechpartnerCopy={state.ansprechpartnerCopy}
        onAnsprechpartnerCopy={state.setAnsprechpartnerCopy}
        copyPossible={state.draft.copyPossible}
        copyToMe={state.copyToMe}
        onCopyToMe={state.setCopyToMe}
      />
      {state.sendTime && (
        <SendTimeFields
          time={state.sendTime}
          onTime={state.setSendTime}
          error={fehler("date")}
          focus={state.timeClicked}
          schedulerOff={state.schedule?.schedulerOff === true}
        />
      )}
      {error && (
        <div className="banner banner-danger" role="alert" style={{ overflowWrap: "anywhere" }}>
          {error}
        </div>
      )}
      <SendActions state={state} busy={busy} onCancel={onCancel} />
    </form>
  );
}

/** Knöpfe unter dem Formular; einer davon sendet oder plant, je nachdem, ob ein Termin gewählt ist (#4062) */
function SendActions({ state, busy, onCancel }: { state: ReturnType<typeof useMailFormState>; busy: boolean; onCancel: (() => void) | undefined }) {
  const { schedule, sendTime, setSendTime, setTimeClicked } = state;
  const planned = schedule?.planned;
  const onToggle = () => {
    setTimeClicked(true);
    setSendTime(sendTime ? null : (planned?.time ?? schedule?.suggestion ?? null));
  };
  return (
    <div className="actions">
      {onCancel && (
        <button type="button" className="btn" disabled={busy} onClick={onCancel}>
          Abbrechen
        </button>
      )}
      {schedule && (
        <button type="button" className="btn" disabled={busy} onClick={onToggle}>
          {sendTime ? "Jetzt senden …" : "Später senden …"}
        </button>
      )}
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {sendTime ? (busy ? "Plant …" : "Versand planen") : busy ? "Sendet …" : "Jetzt senden"}
      </button>
    </div>
  );
}

/**
 * Die beiden Kopien unter dem Empfänger (#912, #272): an den Ansprechpartner am Beleg, wenn er eine Adresse hat, und
 * blind an sich selbst, wenn es dafür eine Adresse gibt. Beim Angebot ist der Ansprechpartner schon der Empfänger, dort entfällt die erste Kopie.
 */
export function KopieWahl({
  ansprechpartnerEmail,
  ansprechpartnerCopy,
  onAnsprechpartnerCopy,
  copyPossible,
  copyToMe,
  onCopyToMe,
}: {
  ansprechpartnerEmail: string;
  ansprechpartnerCopy: boolean;
  onAnsprechpartnerCopy: (an: boolean) => void;
  copyPossible: boolean;
  copyToMe: boolean;
  onCopyToMe: (an: boolean) => void;
}) {
  return (
    <>
      {ansprechpartnerEmail && (
        <label className="checkbox" style={{ overflowWrap: "anywhere" }}>
          <input type="checkbox" checked={ansprechpartnerCopy} onChange={(e) => onAnsprechpartnerCopy(e.target.checked)} />
          Kopie an {ansprechpartnerEmail}
        </label>
      )}
      {copyPossible && (
        <label className="checkbox">
          <input type="checkbox" checked={copyToMe} onChange={(e) => onCopyToMe(e.target.checked)} />
          Blindkopie an mich
        </label>
      )}
    </>
  );
}

/** Was Haben beim Senden unter den Text setzt: Signatur (#4021) und Pflichtangaben */
function SignaturVorschau({ text, teile: { eigene, logo, pflichtangaben } }: { text: string; teile: Draft["signaturTeile"] }) {
  const signatur = eigene ? `die Signatur${logo ? " mit Logo" : ""}` : logo ? "das Logo" : "";
  const teile = [signatur, pflichtangaben ? "die Pflichtangaben der Firma" : ""].filter(Boolean).join(" und ");
  if (!teile) return null;
  return (
    <div className="small muted" style={{ overflowWrap: "anywhere" }}>
      <p style={{ margin: 0 }}>
        Darunter hängt Haben {teile} an{text ? ":" : "."}
      </p>
      {/* Das Trennzeichen steht nur im Textteil der Mail */}
      {text && <p style={{ margin: "4px 0 0", whiteSpace: "pre-line" }}>{text.replace(/^-- \n/, "")}</p>}
    </div>
  );
}
