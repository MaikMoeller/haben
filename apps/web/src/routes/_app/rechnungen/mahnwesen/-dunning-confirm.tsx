import { DUNNING_LEVELS, formatEuro } from "@haben/core";
import { ConfirmDialog } from "../../../../components/ConfirmDialog.tsx";
import { formatDate } from "../../../../lib/format.ts";
import type { DunningDraft, DunningForm } from "./-dunning-form.ts";

/** Kurzform der Rückfrage am Knopf „erstellen“: Tooltip und Beschreibung für Screenreader (DESIGN.md, Beleg-Editoren) */
export const CREATE_HINT = "Danach nicht mehr änderbar, Haben speichert das PDF";
export const CREATE_HINT_ID = "mahnung-erstellen-hinweis";

type Props = { draft: DunningDraft; form: DunningForm; changed: boolean; onConfirm: () => void; onClose: () => void };

/**
 * Rückfrage vor dem Erstellen: Eine Mahnung lässt sich danach weder ändern noch löschen. Die Seite setzt sie erst nach der
 * Prüfung der Felder ein, vorher kann die Frist leer sein. `changed`: Was zuvor bestätigt war, galt nicht mehr
 */
export function CreateDunningDialog({ draft, form, changed, onConfirm, onClose }: Props) {
  const { label } = DUNNING_LEVELS[form.level];
  return (
    <ConfirmDialog
      open
      title={`${label} erstellen?`}
      confirmLabel={`${label} erstellen`}
      facts={[
        { label: "Rechnung", value: draft.invoice.number },
        { label: "Kunde", value: draft.invoice.customer },
        { label: "Neue Zahlungsfrist", value: formatDate(form.dueDate) },
        { label: "Zu zahlen", value: formatEuro(form.amounts.total), strong: true },
      ]}
      onConfirm={onConfirm}
      onClose={onClose}
    >
      {changed && <p>Die Angaben haben sich inzwischen geändert, erstellt ist noch nichts. Prüfe Kunde und Betrag.</p>}
      <p>Haben speichert die Mahnung als PDF und öffnet es. Verschickt wird sie damit noch nicht.</p>
      <p>Danach lässt sie sich nicht mehr ändern.</p>
    </ConfirmDialog>
  );
}
