import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { getKontaktVorgaben } from "../server/functions/company.ts";
import type { ContactInput } from "../server/modules/stammdaten/index.ts";
import { ContactForm, type SavedContact } from "./ContactForm.tsx";
import type { IbanSuggestion } from "./ContactFormTeile.tsx";
import { FormDialog } from "./FormDialog.tsx";

const TITLE = { kunde: "Neuen Kunden anlegen", lieferant: "Neuen Lieferanten anlegen" } as const;
/** Der Knopf nimmt den Titel auf, damit er sagt, was er anlegt (#2108) */
const ANLEGEN = { kunde: "Kunden anlegen", lieferant: "Lieferanten anlegen" } as const;

/**
 * Neuen Kontakt anlegen, wo er gebraucht wird (Rechnungsentwurf, wiederkehrende Rechnung, Beleg, Dauerbeleg, #330): Kunde
 * oder Lieferant ist nur die Vorbelegung der Rolle, im Formular gehen beide. Abbrechen und Fehler lassen die Eingaben
 * draußen stehen. Darf im Formular der Seite stehen (Beleg prüfen): FormDialog hängt am body, und Redact reicht das Absenden
 * wie der Browser nur im DOM weiter. React DOM gäbe es über das Portal an das äußere Formular weiter, und das speicherte mit
 * (e2e zu #1835). Gibt es die USt-IdNr. schon, weist das Formular darauf hin (UstIdHinweis).
 */
export function NewContactDialog({
  rolle,
  name,
  prefill = {},
  ibanSuggestion = null,
  onSaved,
  onPickExisting,
  onClose,
}: {
  rolle: "kunde" | "lieferant";
  /** Getippter Name; null = geschlossen */
  name: string | null;
  /** Was das Formular schon weiß (Name, USt-IdNr., bei einem Beleg auch Anschrift und E-Mail aus der E-Rechnung oder der KI-Auslesung) */
  prefill?: Partial<ContactInput>;
  /** IBAN vom Beleg zum ausdrücklichen Übernehmen (#329) */
  ibanSuggestion?: IbanSuggestion | null;
  onSaved: (saved: SavedContact) => void;
  onPickExisting: (id: string) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const loadVorgaben = useServerFn(getKontaktVorgaben);
  const [firmenZahlungsziel, setFirmenZahlungsziel] = useState<number>();
  const kundeOffen = rolle === "kunde" && name !== null;

  // Für den Hinweis auf zu lange Skontostufen (#2585). Der Dialog wartet nicht darauf: Ohne den Wert fehlt nur der Hinweis
  useEffect(() => {
    if (!kundeOffen) return;
    const geschlossen = new AbortController();
    loadVorgaben().then(
      (vorgaben) => {
        if (!geschlossen.signal.aborted) setFirmenZahlungsziel(vorgaben.firmenZahlungsziel);
      },
      () => {},
    );
    // Beim nächsten Öffnen zählt nur, was dann geladen wird: Das Ziel kann sich inzwischen geändert haben
    return () => {
      geschlossen.abort();
      setFirmenZahlungsziel(undefined);
    };
  }, [kundeOffen, loadVorgaben]);

  return (
    <FormDialog open={name !== null} title={TITLE[rolle]} onClose={onClose}>
      <ContactForm
        contact={null}
        anlegenText={ANLEGEN[rolle]}
        prefill={{ ...prefill, ...(name ? { name } : {}), isCustomer: rolle === "kunde", isSupplier: rolle === "lieferant" }}
        ibanSuggestion={ibanSuggestion}
        {...(firmenZahlungsziel === undefined ? {} : { firmenZahlungsziel })}
        onSaved={(saved) => {
          onSaved(saved);
          // Die Kontaktliste neu laden; die übrigen Eingaben bleiben stehen, das Formular wird nicht neu aufgebaut
          void router.invalidate();
          onClose();
        }}
        onPickExisting={(id) => {
          onPickExisting(id);
          onClose();
        }}
        onCancel={onClose}
      />
    </FormDialog>
  );
}
