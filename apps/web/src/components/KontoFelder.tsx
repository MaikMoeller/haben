import { Link } from "@tanstack/react-router";
import { authFehlertext } from "../lib/auth-fehler.ts";
import { authClient } from "../lib/auth-client.ts";
import { suggestPasskeyName } from "../lib/passkey-name.ts";
import { PASSWORT_MIN } from "../lib/passwort.ts";
import { emailFehler, type FieldErrors } from "../lib/use-submit-check.ts";
import { Field } from "./Field.tsx";

export interface Konto {
  name: string;
  email: string;
  password: string;
}

export const LEERES_KONTO: Konto = { name: "", email: "", password: "" };

/** Fehler der Felder für useSubmitCheck; die Grenze des Passworts prüft der Server noch einmal */
export function kontoFehler(konto: Konto): FieldErrors<keyof Konto> {
  return {
    name: konto.name.trim() === "" ? "Gib deinen Namen ein." : null,
    email: konto.email.trim() === "" ? "Gib deine E-Mail-Adresse ein." : emailFehler(konto.email),
    password:
      konto.password === ""
        ? "Gib ein Passwort ein."
        : konto.password.length < PASSWORT_MIN
          ? `Das Passwort braucht mindestens ${PASSWORT_MIN} Zeichen.`
          : null,
  };
}

/** Name, E-Mail und Passwort eines neuen Kontos: bei der Ersteinrichtung und beim Einlösen einer Einladung */
export function KontoFelder({ konto, onChange, error }: { konto: Konto; onChange: (konto: Konto) => void; error: (key: keyof Konto) => string | undefined }) {
  return (
    <>
      <Field label="Name" error={error("name")}>
        {(control) => (
          <input {...control} name="name" value={konto.name} onChange={(e) => onChange({ ...konto, name: e.target.value })} required autoComplete="name" />
        )}
      </Field>
      <Field label="E-Mail" error={error("email")}>
        {(control) => (
          <input
            {...control}
            name="email"
            type="email"
            value={konto.email}
            onChange={(e) => onChange({ ...konto, email: e.target.value })}
            required
            autoComplete="email"
          />
        )}
      </Field>
      <Field label="Passwort" hint={`Mindestens ${PASSWORT_MIN} Zeichen`} error={error("password")}>
        {(control) => (
          <input
            {...control}
            name="password"
            type="password"
            value={konto.password}
            onChange={(e) => onChange({ ...konto, password: e.target.value })}
            required
            minLength={PASSWORT_MIN}
            autoComplete="new-password"
          />
        )}
      </Field>
    </>
  );
}

/** Passkey aus dem Angebot: ohne eigenes Feld mit dem Namen aus dem Browser (#2301); umbenennen geht in der Karte Passkeys */
export async function addSuggestedPasskey(): Promise<void> {
  const result = await authClient.passkey.addPasskey({ name: suggestPasskeyName() });
  if (result?.error) throw new Error(authFehlertext(result.error, "Der Passkey ließ sich nicht einrichten."));
}

/** Nach dem neuen Konto: Passkey anbieten; „Später“ führt ohne Passkey weiter nach `spaeter` */
export function PasskeyAngebot({
  spaeter,
  onAdd,
  busy,
}: {
  spaeter: "/" | "/einrichtung" | "/steuerberatung" | "/angebote";
  onAdd: () => void;
  busy: boolean;
}) {
  return (
    <>
      <p className="muted">
        Mit einem Passkey meldest du dich künftig mit Fingerabdruck, Gesicht oder PIN deines Geräts an, ohne Passwort. Das Passwort bleibt als Rückfallebene.
      </p>
      <div className="actions">
        <Link to={spaeter} className="btn">
          Später
        </Link>
        <button type="button" className="btn btn-primary" onClick={onAdd} disabled={busy}>
          Passkey hinzufügen
        </button>
      </div>
    </>
  );
}
