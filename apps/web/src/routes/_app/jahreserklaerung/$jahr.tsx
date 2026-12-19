import { tabTitel } from "../../../lib/tab-titel.ts";
import { RECHTSFORMEN, isKapitalgesellschaft } from "@haben/core";
import { Link, createFileRoute, notFound, useNavigate } from "@tanstack/react-router";
import { GewstSection, KapgAngaben, KapgGemeinsameHinweise, KstSection } from "../../../components/KapgErklaerungen.tsx";
import { EricHinweis } from "../../../components/EricHinweis.tsx";
import { getAnnualReturns } from "../../../server/functions/annual.ts";
import styles from "../../../styles/auswertungen.css?url";
import { Reihenfolge } from "../../../components/jahreserklaerung/Reihenfolge.tsx";
import { EstSection } from "./-jahr-est.tsx";
import { GbrSection } from "./-gbr.tsx";
import { GbrKapitalSection } from "./-gbr-kapital.tsx";
import { GbrZuordnungSection } from "./-gbr-zuordnung.tsx";
import { EuerSection, History, UstSection } from "./-jahr-teile.tsx";
import { JahrAuswahl, Zeitraumwahl } from "../../../components/Zeitraumwahl.tsx";
import { jahrSchritt } from "../../../lib/jahre.ts";

export const Route = createFileRoute("/_app/jahreserklaerung/$jahr")({
  loader: ({ params }) => {
    const year = Number(params.jahr);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw notFound();
    return getAnnualReturns({ data: year });
  },
  head: ({ loaderData }) => ({ meta: [{ title: tabTitel(`Jahreserklärung ${loaderData?.year ?? ""}`) }], links: [{ rel: "stylesheet", href: styles }] }),
  component: AnnualPage,
});

function AnnualPage() {
  const data = Route.useLoaderData();
  const navigate = useNavigate();
  const zurueck = jahrSchritt(data.year, -1);
  const vor = jahrSchritt(data.year, 1);
  // GmbH und UG: Körperschaftsteuer statt Einkommensteuer, Bilanz statt EÜR; hier bleibt die Umsatzsteuer
  const gesellschaft = isKapitalgesellschaft(data.rechtsform);
  const bilanz = data.gewinnermittlung === "bilanz";

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Jahreserklärung</div>
          <h1>Steuerjahr {data.year}</h1>
        </div>
        <div className="actions">
          <Zeitraumwahl
            label="Jahr wählen"
            fokus="jahreserklaerung-jahr"
            zurueck={zurueck ? { label: zurueck.label, link: { to: "/jahreserklaerung/$jahr", params: { jahr: String(zurueck.jahr) } } } : null}
            vor={vor ? { label: vor.label, link: { to: "/jahreserklaerung/$jahr", params: { jahr: String(vor.jahr) } } } : null}
          >
            <JahrAuswahl
              jahr={data.year}
              jahre={data.years.includes(data.year) ? data.years : [data.year, ...data.years]}
              onWahl={(jahr) => void navigate({ to: "/jahreserklaerung/$jahr", params: { jahr: String(jahr) } })}
            />
          </Zeitraumwahl>
        </div>
      </div>

      {data.mode === "simuliert" && <EricHinweis />}

      {gesellschaft && (
        <p className="muted small" style={{ margin: 0, maxWidth: 760 }}>
          Umsatzsteuer-, Körperschaftsteuer- und Gewerbesteuererklärung rechnet Haben aus den Buchungen und dem <Link to="/abschluss">Jahresabschluss</Link>.
          Anlage EÜR und den Gewinn für die Einkommensteuer gibt es für {RECHTSFORMEN[data.rechtsform]} nicht.
        </p>
      )}

      <div className="stack" style={{ gap: 24 }}>
        <Reihenfolge data={data} />
        {data.gbr && <GbrSection key={data.year} report={data.gbr} vermerkt={data.euer.submitted !== null} />}
        {data.gbrKapital && <GbrKapitalSection key={data.year} kapital={data.gbrKapital} />}
        {data.gbr && data.gbrZuordnung && (
          <GbrZuordnungSection
            key={data.year}
            year={data.year}
            buchungen={data.gbrZuordnung}
            partners={data.gbr.rows}
            vermerkt={data.euer.submitted !== null}
          />
        )}
        <UstSection data={data} />
        {!bilanz && <EuerSection data={data} />}
        {data.est && <EstSection year={data.year} est={data.est} />}
        {data.kapg && <KapgGemeinsameHinweise data={data} />}
        {data.kapg && <KstSection data={data} />}
        {data.kapg && <GewstSection data={data} />}
        {data.kapg && <KapgAngaben data={data} />}
        <History data={data} />
      </div>
    </>
  );
}
