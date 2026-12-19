import { tabTitel } from "../../lib/tab-titel.ts";
import { createFileRoute, Link, notFound, redirect } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { AuthKarte } from "../../components/AuthKarte.tsx";
import { errorMessage } from "../../lib/format.ts";
import { decideOAuthConsent, getOAuthAvailable, getOAuthConsent } from "../../server/functions/oauth.ts";
import { getAuthState } from "../../server/functions/setup.ts";
import { NEVER_FRAMED_HEADERS } from "../../server/security-headers.ts";

type Anfrage = Record<string, string>;
type Ansicht = { clientName: string; redirectHost: string; fresh: boolean };

const PARAMETER = ["response_type", "client_id", "redirect_uri", "state", "scope", "code_challenge", "code_challenge_method", "resource"];

/**
 * Zustimmung zu einer OAuth-Verbindung (#96), etwa einem Connector in claude.ai. Die Parameter kommen roh aus der Adresse
 * des Browsers: Der Router würde Werte, die wie JSON aussehen, umwandeln, und state muss unverändert zurück.
 */
export const Route = createFileRoute("/oauth/autorisieren")({
  beforeLoad: async () => {
    const state = await getAuthState();
    if (!state.initialized) throw redirect({ to: "/setup" });
    // Ausgeschaltet gibt es den OAuth-Weg nicht, auch nicht diese Seite
    if (!(await getOAuthAvailable())) throw notFound();
    return { angemeldet: !!state.user };
  },
  head: () => ({ meta: [{ title: tabTitel("KI-Assistent verbinden") }] }),
  // In keinem Rahmen (RFC 9700, 4.16), unter jeder Schreibweise der Adresse
  headers: () => NEVER_FRAMED_HEADERS,
  component: ZustimmungsSeite,
});

/** Anmeldung mit Rückkehr auf diese Seite samt unveränderter Anfrage */
const zurAnmeldung = () => `/login?weiter=${encodeURIComponent(window.location.pathname + window.location.search)}`;

function ZustimmungsSeite() {
  const { angemeldet } = Route.useRouteContext();
  const [anfrage, setAnfrage] = useState<Anfrage | null>(null);
  const [ansicht, setAnsicht] = useState<Ansicht | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: nur einmal beim Öffnen prüfen
  useEffect(() => {
    if (!angemeldet) {
      window.location.replace(zurAnmeldung());
      return;
    }
    const { search } = window.location;
    const roh = new URLSearchParams(search);
    const daten = Object.fromEntries(PARAMETER.flatMap((name) => (roh.has(name) ? [[name, roh.get(name)!]] : [])));
    setAnfrage(daten);
    getOAuthConsent({ data: daten })
      .then((ergebnis) => {
        if (ergebnis.kind === "zurueck") window.location.replace(ergebnis.url);
        else if (ergebnis.kind === "fehler") setError(ergebnis.message);
        else setAnsicht(ergebnis);
      })
      .catch((e: unknown) => setError(errorMessage(e)));
  }, []);

  /** Für das Zulassen braucht es eine frische Anmeldung: abmelden und über die Anmeldung hierher zurück */
  async function erneutAnmelden() {
    setBusy(true);
    // Erst hier laden: der Auth-Client bringt den Passkey-Code mit
    const { authClient } = await import("../../lib/auth-client.ts");
    await authClient.signOut();
    window.location.assign(zurAnmeldung());
  }

  async function entscheiden(approve: boolean) {
    if (!anfrage) return;
    setBusy(true);
    setError(null);
    try {
      const { url } = await decideOAuthConsent({ data: { ...anfrage, approve } });
      window.location.assign(url);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <AuthKarte titel="KI-Assistent verbinden">
      {ansicht && (
        <>
          {/* Den Namen wählt der Client bei der Registrierung selbst; er belegt nicht, wer dahintersteht */}
          <p>
            Ein KI-Assistent möchte deine Buchhaltung in Haben lesen. Er nennt sich „{ansicht.clientName}“. Nach der Zustimmung geht es zurück zu{" "}
            <strong>{ansicht.redirectHost}</strong>.
          </p>
          <p>
            <strong>Nur zulassen, wenn du diese Verbindung gerade selbst eingerichtet hast.</strong>
          </p>
          <ul className="muted small">
            <li>Nur lesen: Buchen, Festschreiben und Senden an ELSTER bleiben bei dir in Haben.</li>
            <li>Jeder Aufruf steht unter Einstellungen › KI-Assistenten und API; dort kannst du die Verbindung jederzeit widerrufen.</li>
          </ul>
          {!ansicht.fresh && <p>Zum Zulassen melde dich bitte erneut an; danach kommst du hierher zurück.</p>}
          <div className="actions">
            <button type="button" className="btn" onClick={() => void entscheiden(false)} disabled={busy}>
              Ablehnen
            </button>
            {ansicht.fresh ? (
              <button type="button" className="btn btn-primary" onClick={() => void entscheiden(true)} disabled={busy}>
                Zulassen
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => void erneutAnmelden()} disabled={busy}>
                Erneut anmelden
              </button>
            )}
          </div>
        </>
      )}
      {!ansicht && !error && <p className="muted">Anfrage wird geprüft …</p>}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {/* Ohne Anfrage gibt es weder Ablehnen noch Zulassen, nur den Weg zurück */}
      {!ansicht && error && (
        <div className="actions">
          <Link to="/" className="btn">
            Zur Übersicht
          </Link>
        </div>
      )}
    </AuthKarte>
  );
}
