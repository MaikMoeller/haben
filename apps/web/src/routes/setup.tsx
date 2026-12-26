import { tabTitel } from "../lib/tab-titel.ts";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { AuthKarte } from "../components/AuthKarte.tsx";
import { addSuggestedPasskey, KontoFelder, kontoFehler, LEERES_KONTO, PasskeyAngebot } from "../components/KontoFelder.tsx";
import { SsoSignIn } from "../components/SsoSignIn.tsx";
import { authClient } from "../lib/auth-client.ts";
import { errorMessage } from "../lib/format.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { getAuthState } from "../server/functions/setup.ts";
import { Field } from "../components/Field.tsx";
import { NewTabLink } from "../components/NewTabLink.tsx";

// Die Anleitung nennt, wo der Einrichtungscode steht (Log des Servers)
const CODE_DOCS = "https://haben.app/einrichtung.html#konto-anlegen";

export const Route = createFileRoute("/setup")({
  beforeLoad: async () => {
    const state = await getAuthState();
    // SSO-Modus: Passkeys gibt es nicht, nach der Einrichtung geht es nur über die Anmeldeseite hinein
    if (state.oidc.only && state.user) throw redirect({ to: "/" });
    if (state.initialized && !state.user) throw redirect({ to: "/login" });
    return { state };
  },
  head: () => ({ meta: [{ title: tabTitel("Einrichtung") }] }),
  component: SetupPage,
});

function SetupPage() {
  const { state } = Route.useRouteContext();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [setupCode, setSetupCode] = useState("");
  const [konto, setKonto] = useState(LEERES_KONTO);
  const {
    form,
    error: fieldError,
    check,
  } = useSubmitCheck({
    setupCode: setupCode.trim() === "" ? "Gib den Einrichtungscode ein." : null,
    ...kontoFehler(konto),
  });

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
        fetchOptions: { headers: { "x-haben-setup-code": setupCode.trim() } },
      });
      if (error) setError(error.message ?? "Konto konnte nicht angelegt werden.");
      else await router.invalidate();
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
      // Danach ein paar Fragen zur Einrichtung (#266); sie lassen sich überspringen, die Übersicht erinnert daran
      await router.navigate({ to: "/einrichtung" });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const fehler = error && (
    <p className="field-error" role="alert">
      {error}
    </p>
  );

  if (state.oidc.only) {
    return (
      <AuthKarte titel="Haben einrichten">
        <p className="muted">
          Haben nutzt ausschließlich {state.oidc.name}. Die erste Anmeldung eines Mitglieds der Inhaber-Gruppe richtet Haben ein; danach entstehen Zugänge
          automatisch bei der ersten Anmeldung. Ein Einrichtungscode, Passwort oder Passkey wird nicht gebraucht.
        </p>
        <SsoSignIn name={state.oidc.name} label={`Mit ${state.oidc.name} einrichten`} />
        {fehler}
      </AuthKarte>
    );
  }
  if (state.user) {
    return (
      <AuthKarte titel="Passkey einrichten">
        <PasskeyAngebot spaeter="/einrichtung" onAdd={addPasskey} busy={busy} />
        {fehler}
      </AuthKarte>
    );
  }
  return (
    <AuthKarte titel="Haben einrichten">
      <form ref={form} className="stack" onSubmit={createAccount} noValidate>
        <p className="muted">
          Hier legst du das erste Konto an, den Inhaber mit allen Rechten. Danach richtest du einen Passkey ein: Anmelden mit Fingerabdruck, Gesicht oder PIN
          deines Geräts.
        </p>
        <Field
          label="Einrichtungscode"
          error={fieldError("setupCode")}
          hint={
            <>
              Den Code hat, wer Haben installiert hat. Er steht beim Start im Log des Servers. <NewTabLink href={CODE_DOCS}>So findest du ihn</NewTabLink>.
            </>
          }
        >
          {(control) => (
            <input
              {...control}
              name="setupCode"
              value={setupCode}
              onChange={(e) => setSetupCode(e.target.value)}
              required
              autoComplete="off"
              spellCheck={false}
            />
          )}
        </Field>
        <KontoFelder konto={konto} onChange={setKonto} error={fieldError} />
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Konto anlegen
        </button>
      </form>
      {fehler}
    </AuthKarte>
  );
}
