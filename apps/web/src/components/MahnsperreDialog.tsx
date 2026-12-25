import { belegartWorte, type InvoiceDocumentType } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useState } from "react";
import { useHeute } from "../lib/heute.ts";
import { formatDate } from "../lib/format.ts";
import { useAction } from "../lib/use-action.ts";
import { datumFehler, useSubmitCheck } from "../lib/use-submit-check.ts";
import { setDunningHoldFn } from "../server/functions/dunning.ts";
import { DatumFeld } from "./DatumFeld.tsx";
import { Field } from "./Field.tsx";
import { FormDialog } from "./FormDialog.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";

/** „Nicht mahnen bis …“ (#4051), aus dem Mahnwesen und an der Rechnung */
export function MahnsperreDialog({
  invoice,
  onClose,
  onDone,
}: {
  invoice: { id: string; number: string | null; documentType: InvoiceDocumentType | null };
  onClose: () => void;
  /** Die Seite meldet den Erfolg: Der Auslöser ist dann weg, der Fokus geht auf die Meldung */
  onDone: (message: string) => void;
}) {
  const router = useRouter();
  const save = useServerFn(setDunningHoldFn);
  const today = useHeute();
  const [until, setUntil] = useState("");
  const [reason, setReason] = useState("");
  const { busy, notice, run } = useAction();
  const { form, error, check } = useSubmitCheck({
    until: datumFehler(until, today, ""),
    reason: reason.trim() === "" ? "Gib einen kurzen Grund ein." : null,
  });

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!check()) return;
    void run(async () => {
      await save({ data: { invoiceId: invoice.id, until, reason } });
      await router.invalidate();
      onClose();
      onDone(`${belegartWorte(invoice.documentType).wort} ${invoice.number} wird bis ${formatDate(until)} nicht gemahnt.`);
    });
  }

  const { wort } = belegartWorte(invoice.documentType);
  return (
    <FormDialog open title="Nicht mahnen bis …" onClose={onClose}>
      <form ref={form} onSubmit={onSubmit} aria-label={`${wort} ${invoice.number} nicht mahnen`} noValidate>
        <p style={{ marginBottom: 0 }}>
          {wort} {invoice.number} bleibt offen und überfällig, lässt sich bis dahin aber nicht mahnen. Danach ist sie von selbst wieder dabei.
        </p>
        <Field label="Nicht mahnen bis einschließlich" error={error("until")}>
          {(control) => <DatumFeld {...control} required min={today} value={until} onChange={setUntil} />}
        </Field>
        <Field label="Grund" hint="Nur intern, etwa „Reklamation“ oder „Zahlung zugesagt“. Er steht auf keinem Schreiben." error={error("reason")}>
          {(control) => <input {...control} type="text" required maxLength={200} value={reason} onChange={(event) => setReason(event.target.value)} />}
        </Field>
        <NoticeBanner notice={notice} />
        <div className="actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Abbrechen
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            Nicht mahnen
          </button>
        </div>
      </form>
    </FormDialog>
  );
}
