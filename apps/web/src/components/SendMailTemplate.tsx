import { useState } from "react";
import type { getMailDraft } from "../server/functions/invoice-mail.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Field } from "./Field.tsx";
import { Select } from "./Select.tsx";

type Choice = Awaited<ReturnType<typeof getMailDraft>>["templates"][number];
const STANDARD = "standard";

/**
 * Auswahl der Vorlage (#2501), nur bei mehr als einer für Art und Sprache. Ein Wechsel setzt Betreff und Text neu; sind sie
 * schon geändert, fragt sie vorher, denn die Änderungen gingen verloren.
 */
export function TemplateChoice({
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
