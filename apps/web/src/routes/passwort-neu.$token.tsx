import { tabTitel } from "../lib/tab-titel.ts";
import { createFileRoute } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useState } from "react";
import { AuthKarte, ZurAnmeldung } from "../components/AuthKarte.tsx";
import { Field } from "../components/Field.tsx";
import { errorMessage, formatDateTime } from "../lib/format.ts";
import { PASSWORT_LINK_PFAD, PASSWORT_LINK_UNGUELTIG, PASSWORT_MAX, PASSWORT_MIN } from "../lib/passwort.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { checkPasswordLink } from "../server/functions/zugang.ts";

/** Link eines Inhabers einlösen (#2300): Die Steuerberatung oder „vertrieb“ setzt ein neues Passwort und meldet sich danach an */
export const Route = createFileRoute("/passwort-neu/$token")({
  beforeLoad: async ({ params }) => ({ link: await checkPasswordLink({ data: params.token }) }),
  head: () => ({ meta: [{ title: tabTitel("Neues Passwort") }] }),
  component: NeuesPasswortSeite,
});

async function einloesen(token: string, password: string): Promise<void> {
  const response = await fetch(PASSWORT_LINK_PFAD, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token, password }),
  }).catch(() => {
    throw new Error("Haben ist gerade nicht erreichbar. Versuche es gleich noch einmal.");
  });
  if (response.ok) return;
  const body = (await response.json().catch(() => null)) as { message?: string } | null;
  throw new Error(body?.message ?? "Das Passwort konnte nicht gesetzt werden.");
}

function NeuesPasswortSeite() {
  const { link } = Route.useRouteContext();
  const { token } = Route.useParams();
  const [werte, setWerte] = useState({ password: "", confirm: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fertig, setFertig] = useState(false);
  const {
    form,
    error: fieldError,
    check,
  } = useSubmitCheck({
    password:
      werte.password === ""
        ? "Gib ein neues Passwort ein."
        : werte.password.length < PASSWORT_MIN
          ? `Das Passwort braucht mindestens ${PASSWORT_MIN} Zeichen.`
          : null,
    confirm:
      werte.confirm === ""
        ? "Gib das neue Passwort noch einmal ein."
        : werte.confirm !== werte.password
          ? "Die beiden Passwörter stimmen nicht überein."
          : null,
  });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!check()) return;
    setBusy(true);
    setError(null);
    try {
      await einloesen(token, werte.password);
      setFertig(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const karte = (titel: string, inhalt: ReactNode, fokus = false) => (
    <AuthKarte titel={titel} fokus={fokus}>
      {inhalt}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </AuthKarte>
  );

  if (fertig) {
    return karte(
      "Passwort gesetzt",
      <>
        <p className="muted">Dein neues Passwort gilt. Alle Sitzungen dieses Zugangs sind beendet; melde dich jetzt mit dem neuen Passwort an.</p>
        <ZurAnmeldung />
      </>,
      true,
    );
  }
  if (link.unavailable) {
    return karte(
      "Kein Passwort in Haben",
      <>
        <p className="muted">Haben nutzt ausschließlich SSO. Die Anmeldung und das Passwort verwaltet der Anmeldedienst.</p>
        <ZurAnmeldung />
      </>,
    );
  }
  if (!link.valid) {
    return karte(
      "Link ungültig",
      <>
        <p className="muted">{PASSWORT_LINK_UNGUELTIG}</p>
        <ZurAnmeldung />
      </>,
    );
  }
  return karte(
    "Neues Passwort",
    <form ref={form} className="stack" onSubmit={onSubmit} noValidate>
      <p className="muted">
        Für den Zugang <strong style={{ overflowWrap: "anywhere" }}>{link.email}</strong>. Der Link gilt bis {formatDateTime(link.expiresAt)}. Nach dem Setzen
        sind alle Sitzungen dieses Zugangs beendet; melde dich dann mit dem neuen Passwort an. Deine Passkeys bleiben.
      </p>
      {/* Für den Passwortmanager: zu welchem Konto das neue Passwort gehört */}
      <input type="email" name="username" autoComplete="username" value={link.email} readOnly hidden />
      <Field label="Neues Passwort" hint={`Mindestens ${PASSWORT_MIN} Zeichen`} error={fieldError("password")}>
        {(control) => (
          <input
            {...control}
            name="password"
            type="password"
            value={werte.password}
            onChange={(e) => setWerte({ ...werte, password: e.target.value })}
            required
            minLength={PASSWORT_MIN}
            maxLength={PASSWORT_MAX}
            autoComplete="new-password"
          />
        )}
      </Field>
      <Field label="Neues Passwort bestätigen" error={fieldError("confirm")}>
        {(control) => (
          <input
            {...control}
            name="confirm"
            type="password"
            value={werte.confirm}
            onChange={(e) => setWerte({ ...werte, confirm: e.target.value })}
            required
            maxLength={PASSWORT_MAX}
            autoComplete="new-password"
          />
        )}
      </Field>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        Passwort setzen
      </button>
    </form>,
  );
}
