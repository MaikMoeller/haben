import { tabTitel } from "../../lib/tab-titel.ts";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";
import { z } from "zod/mini";
import { AuthKarte } from "../../components/AuthKarte.tsx";
import { SsoSignIn } from "../../components/SsoSignIn.tsx";
import { meldeSsoErneuerung, vergissSsoPopup } from "../../lib/sso-erneuerung.ts";
import { SSO_ERNEUERN_PATH } from "../../lib/sso-vorab.ts";
import { getAuthState } from "../../server/functions/setup.ts";

export const Route = createFileRoute("/sso/erneuern")({
  validateSearch: z.object({ v: z.string().check(z.regex(/^[0-9a-f-]{36}$/)), anmelden: z.optional(z.string()) }),
  beforeLoad: async () => {
    const state = await getAuthState();
    return { fertig: state.user !== null, name: state.oidc.name };
  },
  head: () => ({ meta: [{ title: tabTitel("Anmeldung erneuern") }] }),
  component: SsoErneuernSeite,
});

function SsoErneuernSeite() {
  const { v } = Route.useSearch();
  const { fertig, name } = Route.useRouteContext();
  useEffect(() => {
    if (!fertig) return;
    meldeSsoErneuerung(v, "fertig");
    vergissSsoPopup();
    window.close();
  }, [fertig, v]);

  if (fertig) {
    return (
      <AuthKarte titel="Anmeldung abgeschlossen" fokus>
        <p>Du kannst dieses Fenster schließen und zum ursprünglichen Haben-Fenster zurückkehren.</p>
        <div className="actions">
          <Link to="/" className="btn btn-primary">
            Zur Übersicht
          </Link>
        </div>
      </AuthKarte>
    );
  }

  return (
    <AuthKarte titel="Anmeldung erneuern">
      <p>Schließe die Anmeldung in diesem Fenster ab. Der Entwurf im ursprünglichen Haben-Fenster bleibt erhalten.</p>
      <SsoSignIn name={name} autoStart callbackURL={`${SSO_ERNEUERN_PATH}?v=${encodeURIComponent(v)}`} erneuerung={v} />
    </AuthKarte>
  );
}
