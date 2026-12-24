import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage } from "../lib/format.ts";
import { uploadInvoiceAttachments } from "../server/functions/invoice-attachments.ts";
import { getMailDraft, sendDocumentMail } from "../server/functions/invoice-mail.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { AttachmentNames } from "./AttachmentNames.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Field } from "./Field.tsx";
import { Select } from "./Select.tsx";
import { ZusatzAnhaenge, uploadPendingAttachments } from "./SendMailAttachments.tsx";

type Draft = Awaited<ReturnType<typeof getMailDraft>>;

/** Zusätzliche Anhänge zur Auswahl gibt es bei Rechnung (#272) und Angebot (#415) */
function extraAttachmentsOf(draft: Draft): { id: string; filename: string }[] {
  return "extraAttachments" in draft ? (draft.extraAttachments as { id: string; filename: string }[]) : [];
}

/** Hält Entwurf, Felder und lokal ausgewählte Anhänge des Versandformulars zusammen */
function useMailFormState(kind: "rechnung" | "mahnung" | "angebot", id: string) {
  const router = useRouter();
  const load = useServerFn(getMailDraft);
  const upload = useServerFn(uploadInvoiceAttachments);
  const [draft, setDraft] = useState<Draft | null>(null);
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
    load({ data: { kind, id } })
      .then((d) => {
        if (!active) return;
        loadedKey.current = key;
        setDraft(d);
        setTo(d.to);
        setSubject(d.subject);
        setBody(d.body);
        setAttachmentIds(extraAttachmentsOf(d).map((a) => a.id));
      })
      .catch((e: unknown) => active && setLoadError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [load, kind, id]);

  async function prepareAttachmentIds(): Promise<{ ids: string[]; uploaded: boolean; error: string | null }> {
    if (kind !== "rechnung" || pendingFiles.length === 0) return { ids: attachmentIds, uploaded: false, error: null };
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
    return { ids: nextIds, uploaded: addedRows.length > 0, error: errors.length > 0 ? errors.join(" ") : null };
  }

  return {
    router,
    draft,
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

/**
 * Formular zum Versand einer Rechnung, Mahnung oder eines Angebots per E-Mail. Empfänger, Betreff und Text kommen aus der
 * Vorlage und lassen sich vor dem Senden ändern. Gibt es mehrere Vorlagen für Art und Sprache (#2501), wählt man darunter.
 */
export function SendMailForm({ kind, id, onDone }: { kind: "rechnung" | "mahnung" | "angebot"; id: string; onDone: (message: string) => void }) {
  const send = useServerFn(sendDocumentMail);
  const state = useMailFormState(kind, id);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const error = submitError ?? state.loadError;

  const {
    form,
    error: fehler,
    check,
  } = useSubmitCheck({
    to: state.to.trim() === "" ? "Trag die E-Mail-Adresse ein." : null,
    subject: state.subject.trim() === "" ? "Trag einen Betreff ein." : null,
    body: state.body.trim() === "" ? "Trag den Text der E-Mail ein." : null,
  });

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!check()) return;
    setBusy(true);
    setSubmitError(null);
    try {
      const prepared = await state.prepareAttachmentIds();
      if (prepared.error) {
        if (prepared.uploaded) void state.router.invalidate();
        setSubmitError(prepared.error);
        return;
      }
      const mail = { to: state.to, subject: state.subject, body: state.body, copyToMe: state.copyToMe, ansprechpartnerCopy: state.ansprechpartnerCopy };
      const result = await send({ data: kind === "mahnung" ? { kind, id, mail } : { kind, id, mail: { ...mail, attachmentIds: prepared.ids } } });
      if (result.ok) {
        onDone(`An ${state.to} gesendet.`);
        return;
      }
      if (prepared.uploaded) void state.router.invalidate();
      setSubmitError(`Nicht gesendet: ${result.error}`);
    } catch (e) {
      setSubmitError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (!state.draft) {
    return error ? (
      <div className="banner banner-danger" role="alert">
        {error}
      </div>
    ) : (
      <p className="small muted" style={{ margin: 0 }}>
        Lädt …
      </p>
    );
  }
  if (!state.draft.configured) {
    return (
      <p className="small" style={{ margin: 0 }}>
        Für den Versand fehlt noch der E-Mail-Zugang:{" "}
        <Link to="/einstellungen" search={{ bereich: "email" }}>
          Einstellungen › E-Mail
        </Link>
        .
      </p>
    );
  }

  return (
    <form
      ref={form}
      className="stack"
      style={{ gap: 10 }}
      onSubmit={onSubmit}
      noValidate
      aria-label={`${{ rechnung: "Rechnung", mahnung: "Mahnung", angebot: "Angebot" }[kind]} per E-Mail senden`}
    >
      {state.draft.absender && (
        <p className="small muted" style={{ margin: 0, overflowWrap: "anywhere" }}>
          Absender: {state.draft.absender}
        </p>
      )}
      <EmpfaengerFeld to={state.to} onTo={state.setTo} quelle={state.draft.empfaengerQuelle} vorbelegt={Boolean(state.draft.to)} error={fehler("to")} />
      <TemplateChoice choices={state.draft.templates} subject={state.subject} body={state.body} setSubject={state.setSubject} setBody={state.setBody} />
      <Field label="Betreff" error={fehler("subject")}>
        {(control) => <input {...control} value={state.subject} onChange={(e) => state.setSubject(e.target.value)} required />}
      </Field>
      <Field label="Text" error={fehler("body")}>
        {(control) => <textarea {...control} value={state.body} onChange={(e) => state.setBody(e.target.value)} rows={8} required />}
      </Field>
      {state.draft.signature && (
        <div className="small muted" style={{ overflowWrap: "anywhere" }}>
          <p style={{ margin: 0 }}>Darunter hängt Haben die Pflichtangaben der Gesellschaft an (§ 35a GmbHG):</p>
          <p style={{ margin: "4px 0 0", whiteSpace: "pre-line" }}>{state.draft.signature}</p>
        </div>
      )}
      <AttachmentNames names={state.draft.attachments} />
      <ZusatzAnhaenge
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
      />
      <KopieWahl
        ansprechpartnerEmail={kind !== "angebot" && "ansprechpartnerEmail" in state.draft ? state.draft.ansprechpartnerEmail : ""}
        ansprechpartnerCopy={state.ansprechpartnerCopy}
        onAnsprechpartnerCopy={state.setAnsprechpartnerCopy}
        copyPossible={state.draft.copyPossible}
        copyToMe={state.copyToMe}
        onCopyToMe={state.setCopyToMe}
      />
      {error && (
        <div className="banner banner-danger" role="alert" style={{ overflowWrap: "anywhere" }}>
          {error}
        </div>
      )}
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Sendet …" : "Jetzt senden"}
        </button>
      </div>
    </form>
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

/** Empfänger mit Quelle (#912) oder dem Hinweis, dass beim Kunden keine Adresse hinterlegt ist */
function EmpfaengerFeld({
  to,
  onTo,
  quelle,
  vorbelegt,
  error,
}: {
  to: string;
  onTo: (to: string) => void;
  quelle: string;
  /** Der Entwurf hatte schon eine Adresse; sonst steht der Hinweis zum Nachtragen */
  vorbelegt: boolean;
  error: string | null | undefined;
}) {
  return (
    <>
      <Field label="An" error={error}>
        {(control) => <input {...control} value={to} onChange={(e) => onTo(e.target.value)} placeholder="kunde@example.com" required />}
      </Field>
      {quelle && (
        <p className="small muted" style={{ margin: "-4px 0 0" }}>
          Empfänger {quelle}.
        </p>
      )}
      {!vorbelegt && (
        <p className="small muted" style={{ margin: "-6px 0 0" }}>
          Beim Kunden ist keine E-Mail-Adresse hinterlegt; im Kontakt eintragen, dann ist sie beim nächsten Mal vorbelegt.
        </p>
      )}
    </>
  );
}

type Choice = Draft["templates"][number];
const STANDARD = "standard";

/**
 * Auswahl der Vorlage (#2501), nur bei mehr als einer für Art und Sprache. Ein Wechsel setzt Betreff und Text neu; sind sie
 * schon geändert, fragt sie vorher, denn die Änderungen gingen verloren.
 */
function TemplateChoice({
  choices,
  subject,
  body,
  setSubject,
  setBody,
}: {
  choices: Choice[];
  subject: string;
  body: string;
  setSubject: (text: string) => void;
  setBody: (text: string) => void;
}) {
  const [chosenId, setChosenId] = useState(STANDARD);
  const [pending, setPending] = useState<string | null>(null);
  if (choices.length < 2) return null;
  const find = (id: string) => choices.find((c) => (c.id ?? STANDARD) === id);
  const apply = (id: string) => {
    const choice = find(id);
    if (!choice) return;
    setChosenId(id);
    setSubject(choice.subject);
    setBody(choice.body);
  };
  const chosen = find(chosenId);
  const choose = (id: string) => (chosen && (subject !== chosen.subject || body !== chosen.body) ? setPending(id) : apply(id));
  return (
    <>
      <Field label="Vorlage">
        {(control) => <Select {...control} value={chosenId} options={choices.map((c) => ({ value: c.id ?? STANDARD, label: c.name }))} onChange={choose} />}
      </Field>
      <ConfirmDialog
        open={pending !== null}
        title="Betreff und Text ersetzen?"
        confirmLabel="Ersetzen"
        danger
        onConfirm={() => {
          if (pending !== null) apply(pending);
          setPending(null);
        }}
        onClose={() => setPending(null)}
      >
        <p>Du hast Betreff oder Text geändert. Mit der anderen Vorlage gehen diese Änderungen verloren.</p>
      </ConfirmDialog>
    </>
  );
}
