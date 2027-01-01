import { type Belegart, belegartWorte } from "@haben/core";
import { type ReactNode, useEffect, useRef } from "react";
import { ConfirmDialog, type ConfirmFact } from "./ConfirmDialog.tsx";
import { ContactCombobox } from "./ContactCombobox.tsx";
import type { SavedContact } from "./ContactForm.tsx";
import { Field } from "./Field.tsx";
import { Icon } from "./Icon.tsx";
import type { readForeignInvoice } from "../server/functions/fremdrechnung.ts";

/* Teile der Formulare unter „Ausgangsrechnung hochladen“: Rechnung (ForeignInvoiceForm.tsx), Storno und Korrekturen */

type Read = Awaited<ReturnType<typeof readForeignInvoice>>;

/** Meldung am Feld „Kunde“, wie sie auch der Server nennt */
export const KUNDE_FEHLT = "Der Kunde fehlt.";

/** Hinweise aus dem Lesen der Datei */
export function Warnungen({ texte }: { texte: readonly string[] }) {
  return texte.map((text) => (
    <div key={text} className="banner banner-warn" role="status">
      <Icon name="alert" />
      <span>{text}</span>
    </div>
  ));
}

export function FehlerBanner({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div className="banner banner-danger" role="alert">
      <Icon name="alert" />
      <span>{text}</span>
    </div>
  );
}

/** Hinweise aus dem Lesen der Datei und der Fehler beim Übernehmen über dem Formular */
export function FormMessages({ warnings, error }: { warnings: readonly string[]; error: string | null }) {
  if (warnings.length === 0 && !error) return null;
  return (
    <div className="form-section">
      <Warnungen texte={warnings} />
      <FehlerBanner text={error} />
    </div>
  );
}

/** Angaben aus der E-Rechnung, die sich nicht ändern lassen (`dl.facts`) */
export function DateiAngaben({ angaben }: { angaben: readonly { name: string; wert: string; betrag?: boolean }[] }) {
  return (
    <dl className="facts" style={{ maxWidth: 520 }}>
      {angaben.map(({ name, wert, betrag }) => (
        <div key={name} style={{ display: "contents" }}>
          <dt>{name}</dt>
          <dd className={betrag ? "amount" : undefined}>{wert}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Rückfrage vor dem Übernehmen: Haben schreibt fest und bucht (DESIGN.md, Rückfragen) */
export function UebernahmeRueckfrage({
  open,
  title,
  confirmLabel,
  datumsfrage,
  folge,
  facts,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  confirmLabel: string;
  facts: readonly ConfirmFact[];
  datumsfrage?: string | null;
  /** Was die Übernahme außer dem Beleg selbst noch bewirkt */
  folge?: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <ConfirmDialog open={open} title={title} confirmLabel={confirmLabel} facts={facts} onConfirm={onConfirm} onClose={onClose}>
      {datumsfrage && (
        <p>
          <strong>{datumsfrage}</strong>
        </p>
      )}
      {folge && <p>{folge}</p>}
      <p>Haben schreibt fest und bucht; Nummer und Original bleiben die aus dem Fremdsystem. Danach lässt sich nichts mehr ändern.</p>
    </ConfirmDialog>
  );
}

/** „Abbrechen“ und die Hauptaktion, ohne `aktion` nur „Abbrechen“; solange der Server arbeitet, sagt es ihr Text */
export function FormFooter({ aktion, busy, onClose }: { aktion: string | null; busy: boolean; onClose: () => void }) {
  return (
    <div className="actions form-footer">
      <button type="button" className="btn" onClick={onClose}>
        Abbrechen
      </button>
      {aktion && (
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {aktion}
        </button>
      )}
    </div>
  );
}

/** Kunde wählen oder anlegen; der Dialog „Neuer Kunde“ steht neben dem Formular (siehe ForeignInvoiceForm.tsx) */
export function CustomerSection({
  art,
  proposal,
  customers,
  contactId,
  error,
  vomServer,
  onContactId,
  onNewContact,
  onContactSaved,
  children,
}: {
  art?: Belegart;
  proposal: Read["proposal"];
  customers: Read["customers"];
  contactId: string;
  /** Fehler am Feld nach dem Prüfen beim Absenden (useSubmitCheck) */
  error?: string | undefined;
  /** Fehler am Feld, den erst der Server beim Übernehmen gemeldet hat; der Fokus springt hin */
  vomServer?: string | null;
  onContactId: (id: string) => void;
  /** Öffnet den Dialog mit diesem Namen als Vorgabe */
  onNewContact: (name: string) => void;
  onContactSaved: (saved: SavedContact) => void;
  /** Weitere Felder zum Kunden */
  children?: ReactNode;
}) {
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (vomServer) section.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [vomServer]);
  return (
    <section ref={section} className="form-section" aria-labelledby="fremdrechnung-kunde">
      <h3 id="fremdrechnung-kunde">Kunde</h3>
      <Field
        label="Kunde"
        error={vomServer ?? error}
        hint={
          proposal.buyerName && !proposal.contactId
            ? `Auf der ${belegartWorte(art).wort}: ${proposal.buyerName}. Dazu gibt es keinen eindeutigen Kontakt.`
            : undefined
        }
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
      {children}
    </section>
  );
}
