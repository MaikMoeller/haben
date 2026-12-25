import { tabTitel } from "../lib/tab-titel.ts";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { type ReactNode, useState, type FormEvent } from "react";
import { AuthKarte, ZurAnmeldung } from "../components/AuthKarte.tsx";
import { addSuggestedPasskey, KontoFelder, kontoFehler, LEERES_KONTO, PasskeyAngebot } from "../components/KontoFelder.tsx";
import { authClient } from "../lib/auth-client.ts";
import { errorMessage, formatDateTime } from "../lib/format.ts";
import { type EinladbareRolle, ROLLEN_LABEL, startseite } from "../lib/rollen.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { getAuthState } from "../server/functions/setup.ts";
import { checkInvitation } from "../server/functions/zugang.ts";

/** Einladung einlösen: Konto mit Passwort anlegen, danach Passkey hinzufügen */
export const Route = createFileRoute("/einladung/$token")({
  beforeLoad: async ({ params }) => {
    const [state, invitation] = await Promise.all([getAuthState(), checkInvitation({ data: params.token })]);
    return { state, invitation };
  },
  head: () => ({ meta: [{ title: tabTitel("Einladung") }] }),
  component: InvitationPage,
});

/** Was der Zugang je Rolle darf, damit die eingeladene Person weiß, was sie anlegt */
const ZUGANG: Record<EinladbareRolle, { titel: string; text: string }> = {
  steuerberatung: { titel: "Zugang für die Steuerberatung", text: "Der Zugang kann alles ansehen und herunterladen, aber nichts ändern." },
  vertrieb: { titel: `Zugang „${ROLLEN_LABEL.vertrieb}“`, text: "Der Zugang schreibt Angebote und bereitet Rechnungen als Entwurf vor." },
  inhaber: {
    titel: "Zugang als Inhaber",
    text: "Mit diesem Zugang hast du alle Rechte: Du buchst, schreibst Rechnungen fest, sendest an ELSTER, änderst Einstellungen und verwaltest die Zugänge.",
  },
};

function InvitationPage() {
  const { state, invitation } = Route.useRouteContext();
  const { token } = Route.useParams();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState(false);
  // Beim ersten Anzeigen festgehalten: Nach dem Einlösen gibt es die Einladung nicht mehr
  const [ziel] = useState(() => startseite(invitation.valid ? invitation.role : "inhaber"));
  const [konto, setKonto] = useState(LEERES_KONTO);
  const { form, error: fieldError, check } = useSubmitCheck(kontoFehler(konto));

  async function createAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!check()) return;
    setBusy(true);
    setError(null);
    try {
      const { error } = await authClient.signUp.email({
        name: konto.name.trim(),
        email: konto.email.trim(),
        password: konto.password,
        fetchOptions: { headers: { "x-haben-einladung": token } },
      });
      if (error) setError(error.message ?? "Der Zugang konnte nicht angelegt werden.");
      else setAccepted(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function addPasskey() {
    setBusy(true);
    setError(null);
    try {
      await addSuggestedPasskey();
      await router.navigate({ to: ziel });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  /** Wer schon angemeldet ist, meldet sich ab und sieht dann das Formular der Einladung */
  async function abmelden() {
    setBusy(true);
    setError(null);
    try {
      const { error } = await authClient.signOut();
      if (error) {
        setError(error.message ?? "Abmelden fehlgeschlagen.");
        return;
      }
      // Vorgeladene Seiten gehören zur beendeten Sitzung
      router.clearCache();
      await router.invalidate();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const karte = (titel: string, inhalt: ReactNode) => (
    <AuthKarte titel={titel}>
      {inhalt}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </AuthKarte>
  );

  if (accepted) return karte("Passkey einrichten", <PasskeyAngebot spaeter={ziel} onAdd={addPasskey} busy={busy} />);
  if (state.user) {
    return karte(
      "Einladung",
      <>
        <p className="muted">Du bist schon als {state.user.name} angemeldet. Melde dich ab, um mit dieser Einladung einen eigenen Zugang anzulegen.</p>
        <div className="actions">
          <Link to="/" className="btn">
            Zu Haben
          </Link>
          <button type="button" className="btn btn-primary" onClick={() => void abmelden()} disabled={busy}>
            Abmelden
          </button>
        </div>
      </>,
    );
  }
  if (invitation.unavailable) {
    return karte(
      "Einladungen nicht verfügbar",
      <>
        <p className="muted">Haben nutzt ausschließlich SSO. Zugänge vergibt der Betreiber über die Gruppen im Anmeldedienst; danach genügt die Anmeldung.</p>
        <ZurAnmeldung />
      </>,
    );
  }
  if (!invitation.valid) {
    return karte(
      "Einladung ungültig",
      <>
        <p className="muted">Dieser Link ist abgelaufen, schon eingelöst oder zurückgezogen. Bitte einen Inhaber um eine neue Einladung.</p>
        <ZurAnmeldung />
      </>,
    );
  }
  return karte(
    ZUGANG[invitation.role].titel,
    <form ref={form} className="stack" onSubmit={createAccount} noValidate>
      <p className="muted">
        Einladung „{invitation.label}“, gültig bis {formatDateTime(invitation.expiresAt)}. {ZUGANG[invitation.role].text}
      </p>
      <KontoFelder konto={konto} onChange={setKonto} error={fieldError} />
      <button type="submit" className="btn btn-primary" disabled={busy}>
        Zugang anlegen
      </button>
    </form>,
  );
}
