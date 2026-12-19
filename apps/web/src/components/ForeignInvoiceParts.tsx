import { ContactCombobox } from "./ContactCombobox.tsx";
import type { SavedContact } from "./ContactForm.tsx";
import { Field } from "./Field.tsx";
import type { readForeignInvoice } from "../server/functions/fremdrechnung.ts";

/* Teile der Formulare unter „Ausgangsrechnung hochladen“: Rechnung (ForeignInvoiceImport.tsx) und Korrektur vor dem Start */

type Read = Awaited<ReturnType<typeof readForeignInvoice>>;

/** Hinweise aus dem Lesen der Datei und der Fehler beim Übernehmen über dem Formular */
export function FormMessages({ warnings, error }: { warnings: readonly string[]; error: string | null }) {
  if (warnings.length === 0 && !error) return null;
  return (
    <div className="form-section">
      {warnings.map((w) => (
        <div key={w} className="banner banner-warn" role="status">
          {w}
        </div>
      ))}
      {error && (
        <div className="banner banner-danger" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

/** Kunde wählen oder anlegen; der Dialog „Neuer Kunde“ steht neben dem Formular (siehe ForeignInvoiceForm in ForeignInvoiceImport.tsx) */
export function CustomerSection({
  proposal,
  customers,
  contactId,
  error,
  onContactId,
  onNewContact,
  onContactSaved,
}: {
  proposal: Read["proposal"];
  customers: Read["customers"];
  contactId: string;
  /** Fehler am Feld nach dem Prüfen beim Absenden (useSubmitCheck) */
  error?: string | undefined;
  onContactId: (id: string) => void;
  /** Öffnet den Dialog mit diesem Namen als Vorgabe */
  onNewContact: (name: string) => void;
  onContactSaved: (saved: SavedContact) => void;
}) {
  return (
    <section className="form-section" aria-labelledby="fremdrechnung-kunde">
      <h2 id="fremdrechnung-kunde">Kunde</h2>
      <Field
        label="Kunde"
        error={error}
        hint={proposal.buyerName && !proposal.contactId ? `Auf der Rechnung: ${proposal.buyerName}. Dazu gibt es keinen eindeutigen Kontakt.` : undefined}
      >
        {(control) => (
          <ContactCombobox
            {...control}
            rolle="kunde"
            contacts={customers}
            contactId={contactId}
            required
            onChoose={onContactId}
            onCreate={(name) => onNewContact(name || proposal.buyerContact?.name || proposal.buyerName || "")}
            onContactSaved={onContactSaved}
          />
        )}
      </Field>
      <div className="actions">
        <button type="button" className="btn btn-sm" onClick={() => onNewContact(proposal.buyerContact?.name ?? proposal.buyerName ?? "")}>
          Neuen Kunden anlegen
        </button>
      </div>
    </section>
  );
}
