import { gruppierteIban, type KontaktBankverbindung } from "@haben/core";
import { type FormEvent, useId, useState } from "react";
import { useAction } from "../lib/use-action.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import type { NeueBankverbindungInput } from "../server/modules/stammdaten/index.ts";
import { BankAngabenFelder, bankFehler, bankWerte, BankverbindungText, type BankWerte } from "./BankverbindungFelder.tsx";
import { FormDialog } from "./FormDialog.tsx";
import { Icon } from "./Icon.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";

/**
 * „Im Kontakt speichern“ (#915): eine unbekannte IBAN vom Beleg oder aus einem Zahlungseingang als weitere oder bevorzugte
 * Bankverbindung des Kontakts. Vorgewählt ist „weitere“: An die bevorzugte überweist Haben, das soll niemand nebenbei ändern.
 */
export function BankverbindungSpeichernDialog({
  iban,
  kontoinhaber = "",
  kontaktName,
  bankverbindungen,
  alsWeitere,
  onSave,
  onClose,
}: {
  iban: string;
  /** Soweit erkannt, etwa der Name aus dem Umsatz */
  kontoinhaber?: string;
  kontaktName: string;
  /** Alle Bankverbindungen des Kontakts, auch deaktivierte */
  bankverbindungen: readonly KontaktBankverbindung[];
  /** Was an die IBAN geht, sobald der Kontakt sie als weitere kennt; ganzer Satz */
  alsWeitere: string;
  onSave: (neu: NeueBankverbindungInput) => Promise<unknown>;
  onClose: () => void;
}) {
  const vorhanden = bankverbindungen.find((b) => b.iban === iban) ?? null;
  const bisherige = bankverbindungen.find((b) => b.bevorzugt);
  const [werte, setWerte] = useState<BankWerte>(() =>
    bankWerte({ ...vorhanden, iban, kontoinhaber: vorhanden?.kontoinhaber || (kontoinhaber === kontaktName ? "" : kontoinhaber.slice(0, 70)) }),
  );
  const [bevorzugt, setBevorzugt] = useState(false);
  const { form, error, check } = useSubmitCheck(bankFehler(werte));
  const { busy, notice, run } = useAction();

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!check()) return;
    void run(async () => {
      await onSave({ ...werte, bevorzugt });
      onClose();
    });
  }

  return (
    <FormDialog open title="Bankverbindung im Kontakt speichern" onClose={onClose}>
      <form ref={form} onSubmit={onSubmit} aria-label="Bankverbindung im Kontakt speichern" noValidate>
        <div className="banner">
          <Icon name="alert" />
          <span>
            Prüfe vorher über einen Weg, den du schon kennst, ob das Konto dem Kontakt gehört, nicht über Telefonnummer oder E-Mail aus der Nachricht oder
            Rechnung, die diese IBAN nennt. Eine ausgetauschte Bankverbindung ist ein bekanntes Muster für Betrug.
          </span>
        </div>
        <dl className="facts facts-iban">
          <dt>Kontakt</dt>
          <dd>{kontaktName}</dd>
          <dt>IBAN</dt>
          <dd className="mono" translate="no">
            {gruppierteIban(iban)}
          </dd>
        </dl>
        {vorhanden && <p style={{ margin: 0 }}>Die IBAN steht schon im Kontakt, ist dort aber deaktiviert. Beim Speichern gilt sie wieder.</p>}
        <fieldset className="fieldset-plain stack" disabled={busy}>
          {bisherige && <Rang bisherige={bisherige} alsWeitere={alsWeitere} bevorzugt={bevorzugt} onChange={setBevorzugt} />}
          <BankAngabenFelder werte={werte} onChange={(patch) => setWerte((w) => ({ ...w, ...patch }))} error={error} kontaktName={kontaktName} />
        </fieldset>
        {!bisherige && (
          <p style={{ margin: 0 }}>
            {bankverbindungen.length > 0 ? "Im Kontakt ist keine Bankverbindung aktiv." : "Der Kontakt hat noch keine Bankverbindung."} Diese wird die
            bevorzugte: Überweisungen aus Haben gehen dorthin.
          </p>
        )}
        <NoticeBanner notice={notice} />
        <div className="actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Abbrechen
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            Im Kontakt speichern
          </button>
        </div>
      </form>
    </FormDialog>
  );
}

/** Weitere oder bevorzugte Bankverbindung */
function Rang({
  bisherige,
  alsWeitere,
  bevorzugt,
  onChange,
}: {
  bisherige: KontaktBankverbindung;
  alsWeitere: string;
  bevorzugt: boolean;
  onChange: (bevorzugt: boolean) => void;
}) {
  const id = useId();
  return (
    <fieldset className="choice-group">
      <legend>Speichern als</legend>
      <div className="checkbox-hinted">
        <label className="checkbox">
          <input type="radio" name={id} checked={!bevorzugt} aria-describedby={`${id}-weitere`} onChange={() => onChange(false)} />
          Weitere Bankverbindung
        </label>
        <span id={`${id}-weitere`} className="field-hint">
          {alsWeitere} Alles andere geht weiter an <BankverbindungText bankverbindung={bisherige} />.
        </span>
      </div>
      <div className="checkbox-hinted">
        <label className="checkbox">
          <input type="radio" name={id} checked={bevorzugt} aria-describedby={`${id}-bevorzugt`} onChange={() => onChange(true)} />
          Bevorzugte Bankverbindung
        </label>
        <span id={`${id}-bevorzugt`} className="field-hint">
          Überweisungen aus Haben gehen künftig dorthin. Die bisherige bleibt als weitere.
        </span>
      </div>
    </fieldset>
  );
}
