import { tabTitel } from "../../../lib/tab-titel.ts";
import { Link, createFileRoute, notFound } from "@tanstack/react-router";
import { NewTabLink } from "../../../components/NewTabLink.tsx";

/**
 * Eigene Seite (#199): zeigt eine Seite außerhalb von Haben im Rahmen, etwa eine Bestellübersicht aus n8n.
 *
 * `sandbox` erlaubt, was solche Seiten brauchen: Skripte, Formulare, ihre eigene Herkunft (für ihre Anmeldung),
 * Fenster und Downloads (etwa ein Etikett als PDF) und Dialoge (auch `print()`). Nicht erlaubt ist, das Fenster von
 * Haben wegzunavigieren (allow-top-navigation fehlt). Haben ergänzt kein Token und unterdrückt den Referrer.
 * Die Regeln des Browsers für Cookies gelten auch im Rahmen (docs/eigene-seiten.md).
 */
const SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals";

export const Route = createFileRoute("/_app/seiten/$id")({
  loader: ({ context, params }) => {
    const page = context.eigeneSeiten.find((eintrag) => eintrag.id === params.id && eintrag.openMode === "frame");
    if (!page) throw notFound();
    return page;
  },
  head: ({ loaderData }) => ({ meta: [{ title: tabTitel(loaderData?.name ?? "Eigene Seite") }] }),
  component: CustomPage,
});

function CustomPage() {
  const page = Route.useLoaderData();
  const { user } = Route.useRouteContext();
  return (
    <>
      <div className="page-head">
        <div>
          {user.role === "inhaber" && (
            <div className="eyebrow">
              <Link to="/einstellungen" search={{ bereich: "seiten" }}>
                Eigene Seiten
              </Link>
            </div>
          )}
          <h1>{page.name}</h1>
        </div>
        <div className="actions">
          <NewTabLink href={page.url} className="btn">
            In neuem Tab öffnen
          </NewTabLink>
        </div>
      </div>
      {/* key: beim Wechsel zwischen zwei eigenen Seiten einen neuen Rahmen, sonst bliebe der Verlauf der alten Seite darin */}
      <iframe key={page.id} className="custom-page-frame" src={page.url} title={page.name} sandbox={SANDBOX} referrerPolicy="no-referrer" />
    </>
  );
}
