import type { KontaktBankverbindung } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useId, useState } from "react";
import { useAction } from "../lib/use-action.ts";
import { decideDocumentIbanFn } from "../server/functions/sepa.ts";
import { BankverbindungText } from "./BankverbindungFelder.tsx";
import { FormDialog } from "./FormDialog.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";

/** Andere Bankverbindung des Lieferanten für diesen Beleg (#915); der Kontakt bleibt, wie er ist */
export function BankverbindungWaehlen({
  documentId,
  iban,
  rechnungsIban,
  bankverbindungen,
}: {
  documentId: string;
  /** Wohin der Beleg gerade überwiesen würde */
  iban: string;
  rechnungsIban: string | null;
  /** Aktive Bankverbindungen des Kontakts, die bevorzugte zuerst */
  bankverbindungen: readonly KontaktBankverbindung[];
}) {
  const [offen, setOffen] = useState(false);
  return (
    <>
      <button type="button" className="btn btn-sm" onClick={() => setOffen(true)}>
        Andere Bankverbindung
      </button>
      {offen && (
        <WahlDialog documentId={documentId} iban={iban} rechnungsIban={rechnungsIban} bankverbindungen={bankverbindungen} onClose={() => setOffen(false)} />
      )}
    </>
  );
}

function WahlDialog({ documentId, iban, rechnungsIban, bankverbindungen, onClose }: Parameters<typeof BankverbindungWaehlen>[0] & { onClose: () => void }) {
  const router = useRouter();
  const decide = useServerFn(decideDocumentIbanFn);
  const { busy, notice, run } = useAction();
  const [wahl, setWahl] = useState(iban);
  const hinweis = useId();

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      if (wahl !== iban) {
        await decide({ data: { documentId, decision: { wahl: "bankverbindung", kontaktIban: wahl, rechnungsIban } } });
        await router.invalidate({ sync: true });
      }
      onClose();
    });
  }

  return (
    <FormDialog open title="Wohin überweisen?" onClose={onClose}>
      <form onSubmit={onSubmit} aria-label="Bankverbindung wählen" noValidate>
        <fieldset className="choice-group" disabled={busy} aria-describedby={hinweis}>
          <legend>Bankverbindung</legend>
          <p id={hinweis} className="field-hint" style={{ margin: 0 }}>
            Gilt nur für diesen Beleg, im GiroCode und in der SEPA-Datei.
          </p>
          {bankverbindungen.map((b) => (
            <label key={b.iban} className="checkbox">
              <input type="radio" name="bankverbindung" checked={wahl === b.iban} onChange={() => setWahl(b.iban)} />
              <span>
                <BankverbindungText bankverbindung={b} />
                {b.bevorzugt && <span className="muted"> (bevorzugt)</span>}
              </span>
            </label>
          ))}
        </fieldset>
        <NoticeBanner notice={notice} />
        <div className="actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Abbrechen
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            Übernehmen
          </button>
        </div>
      </form>
    </FormDialog>
  );
}
