import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import { getBankverbindungAuswahl } from "../server/functions/bankverbindungen.ts";
import { getKontaktVorgaben } from "../server/functions/company.ts";
import { getContactDetail } from "../server/functions/contacts.ts";
import { getMarkenprofilAuswahl } from "../server/functions/markenprofile.ts";
import { ContactForm, type SavedContact } from "./ContactForm.tsx";
import { FormDialog } from "./FormDialog.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";

type Loaded =
  | {
      contact: Awaited<ReturnType<typeof getContactDetail>>["contact"];
      bankverbindungen: Awaited<ReturnType<typeof getBankverbindungAuswahl>>;
      markenprofile: Awaited<ReturnType<typeof getMarkenprofilAuswahl>>;
      firmenZahlungsziel: number;
    }
  | { error: string };

/**
 * Den in einem Formular gewählten Kontakt bearbeiten, ohne das Formular zu verlassen (Stift in der Kontaktauswahl). Der
 * Dialog öffnet erst, wenn der Kontakt geladen ist, damit der Fokus wie bei jedem Dialog im ersten Feld steht. Nach dem
 * Speichern lädt die Seite ihre Daten neu; die Eingaben des Formulars darunter bleiben stehen. Hält das Formular seine
 * Kontakte selbst (Fremdrechnung), übernimmt es den gespeicherten über `onSaved`. Was der
 * Kontakt beim Wählen vorbelegt hat (Format, Sprache, Zahlungsziel, Skonto), bleibt, wie es ist.
 */
export function EditContactDialog({
  contactId,
  onClose,
  onLoading,
  onSaved,
}: {
  contactId: string | null;
  onClose: () => void;
  /** Der Kontakt ist gespeichert, mit den Eingaben des Formulars */
  onSaved?: ((saved: SavedContact) => void) | undefined;
  /** Läuft das Laden noch (true), oder ist der Dialog offen oder zu (false); der Stift zeigt es an */
  onLoading?: (loading: boolean) => void;
}) {
  const router = useRouter();
  const load = useServerFn(getContactDetail);
  const loadAccounts = useServerFn(getBankverbindungAuswahl);
  const loadProfiles = useServerFn(getMarkenprofilAuswahl);
  const loadVorgaben = useServerFn(getKontaktVorgaben);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  /** Zählt die Versuche; „Noch einmal versuchen“ lädt neu, ohne die Seite und den Entwurf darunter neu zu laden */
  const [attempt, setAttempt] = useState(0);
  const reportLoading = useRef(onLoading);
  reportLoading.current = onLoading;

  // biome-ignore lint/correctness/useExhaustiveDependencies: versuch löst das erneute Laden aus, ohne im Effekt gelesen zu werden
  useEffect(() => {
    setLoaded(null);
    reportLoading.current?.(contactId !== null);
    if (!contactId) return;
    let current = true;
    const done = (result: Loaded) => {
      if (!current) return;
      setLoaded(result);
      reportLoading.current?.(false);
    };
    Promise.all([load({ data: contactId }), loadAccounts(), loadProfiles(), loadVorgaben()]).then(
      ([detail, bankverbindungen, markenprofile, { firmenZahlungsziel }]) =>
        done({ contact: detail.contact, bankverbindungen, markenprofile, firmenZahlungsziel }),
      () => done({ error: "Der Kontakt ließ sich nicht laden. Versuche es noch einmal; deine Eingaben im Formular bleiben stehen." }),
    );
    return () => {
      current = false;
    };
  }, [contactId, load, loadAccounts, loadProfiles, loadVorgaben, attempt]);

  return (
    <FormDialog open={contactId !== null && loaded !== null} title="Kontakt bearbeiten" onClose={onClose}>
      {loaded && "error" in loaded ? (
        <div className="form-dialog-message">
          <NoticeBanner notice={{ tone: "danger", text: loaded.error }} />
          <div className="actions">
            <button type="button" className="btn" onClick={onClose}>
              Schließen
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setAttempt((n) => n + 1)}>
              Noch einmal versuchen
            </button>
          </div>
        </div>
      ) : (
        loaded && (
          <ContactForm
            contact={loaded.contact}
            bankverbindungen={loaded.bankverbindungen}
            markenprofile={loaded.markenprofile}
            firmenZahlungsziel={loaded.firmenZahlungsziel}
            onSaved={(saved) => {
              onSaved?.(saved);
              void router.invalidate();
              onClose();
            }}
            onCancel={onClose}
          />
        )
      )}
    </FormDialog>
  );
}
