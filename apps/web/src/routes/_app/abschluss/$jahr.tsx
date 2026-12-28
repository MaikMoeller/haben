import { tabTitel } from "../../../lib/tab-titel.ts";
import { Gesellschafterbeschluss } from "../../../components/abschluss/Gesellschafterbeschluss.tsx";
import { Link, createFileRoute, notFound, useNavigate } from "@tanstack/react-router";
import { EinzelabschlussAblauf } from "../../../components/abschluss/EinzelabschlussAblauf.tsx";
import { AbschlussAblauf } from "../../../components/abschluss/AbschlussAblauf.tsx";
import { Eroeffnungsbilanz } from "../../../components/abschluss/Eroeffnungsbilanz.tsx";
import { JahrAbschliessen } from "../../../components/abschluss/JahrAbschliessen.tsx";
import { OffenePunkte } from "../../../components/abschluss/OffenePunkte.tsx";
import { BilanzGuv } from "../../../components/BilanzGuv.tsx";
import { Ebilanz } from "../../../components/Ebilanz.tsx";
import { EricHinweis } from "../../../components/EricHinweis.tsx";
import { Hinterlegung } from "../../../components/Hinterlegung.tsx";
import { Icon } from "../../../components/Icon.tsx";
import { KapgSteuern } from "../../../components/KapgSteuern.tsx";
import { Restlaufzeiten } from "../../../components/Restlaufzeiten.tsx";
import { ABSCHLUSS_NICHT_BESTAETIGT } from "../../../lib/jahresabschluss.ts";
import { getJahresabschluss } from "../../../server/functions/abschluss.ts";
import styles from "../../../styles/auswertungen.css?url";
import { JahrAuswahl, Zeitraumwahl } from "../../../components/Zeitraumwahl.tsx";
import { jahrSchritt, jahrText, laufendesJahr, naheJahre, stichtagText } from "../../../lib/jahre.ts";

export const Route = createFileRoute("/_app/abschluss/$jahr")({
  loader: ({ params }) => {
    const year = Number(params.jahr);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw notFound();
    return getJahresabschluss({ data: year });
  },
  head: ({ loaderData, match }) => ({
    meta: [{ title: tabTitel(`Jahresabschluss ${loaderData ? jahrText(loaderData.year, match.context.wirtschaftsjahr) : ""}`) }],
    links: [{ rel: "stylesheet", href: styles }],
  }),
  component: AbschlussPage,
});

type Data = Awaited<ReturnType<typeof getJahresabschluss>>;
type Kapitalgesellschaft = Extract<Data, { bilanzierend: true }>;

function AbschlussPage() {
  const data = Route.useLoaderData();
  const { wirtschaftsjahrBeginn, wirtschaftsjahr } = Route.useRouteContext();
  const navigate = useNavigate();
  const zurueck = jahrSchritt(data.year, -1, wirtschaftsjahr);
  const vor = jahrSchritt(data.year, 1, wirtschaftsjahr);
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Jahresabschluss</div>
          <h1>Geschäftsjahr {jahrText(data.year, wirtschaftsjahr)}</h1>
        </div>
        <div className="actions">
          <Zeitraumwahl
            label="Jahr wählen"
            fokus="abschluss-jahr"
            zurueck={zurueck ? { label: zurueck.label, link: { to: "/abschluss/$jahr", params: { jahr: String(zurueck.jahr) } } } : null}
            vor={vor ? { label: vor.label, link: { to: "/abschluss/$jahr", params: { jahr: String(vor.jahr) } } } : null}
          >
            <JahrAuswahl
              jahr={data.year}
              jahre={naheJahre(data.year, laufendesJahr(wirtschaftsjahrBeginn))}
              wj={wirtschaftsjahr}
              onWahl={(jahr) => void navigate({ to: "/abschluss/$jahr", params: { jahr: String(jahr) } })}
            />
          </Zeitraumwahl>
        </div>
      </div>
      {data.bilanzierend ? (
        <Report data={data} />
      ) : (
        <p className="muted" style={{ maxWidth: 760 }}>
          Für dieses Jahr gilt die EÜR. Du findest sie unter <Link to="/jahreserklaerung">Jahreserklärung</Link>.
        </p>
      )}
    </>
  );
}

function Report({ data }: { data: Kapitalgesellschaft }) {
  const { wirtschaftsjahr } = Route.useRouteContext();
  const { report } = data;
  const blocking = data.issues.filter((i) => i.tone === "fehler");

  return (
    <div className="stack" style={{ gap: 24 }}>
      {data.kapitalgesellschaft ? <AbschlussAblauf data={data} /> : <EinzelabschlussAblauf data={data} />}
      <div className="banner banner-info" role="note">
        <Icon name="info" />
        <span>
          {data.kapitalgesellschaft
            ? "Entwurf für die Steuerberatung: Bilanz und GuV einer Kleinstkapitalgesellschaft (§ 267a HGB)"
            : "Entwurf für die Steuerberatung: Bilanz und GuV des Einzelunternehmens"}{" "}
          aus den Buchungen, die Posten nach dem DATEV-Kontenrahmen. Rückstellungen, Abgrenzungen und Steuern bucht ihr vorher als manuelle Buchung; die
          Bewertung bleibt Sache der Steuerberatung.
        </span>
      </div>

      <OffenePunkte data={data} />

      <BilanzGuv
        year={data.year}
        report={report}
        names={data.names}
        kontoLinks
        vermerke={data.vermerke}
        stichtag={stichtagText(data.year, wirtschaftsjahr)}
        jahrName={jahrText(data.year, wirtschaftsjahr)}
      />

      {data.eroeffnungsbilanz && <Eroeffnungsbilanz {...data.eroeffnungsbilanz} />}

      {data.restlaufzeiten && <Restlaufzeiten year={data.year} jahrName={jahrText(data.year, wirtschaftsjahr)} data={data.restlaufzeiten} />}

      {data.steuern && <KapgSteuern year={data.year} data={data.steuern} closed={Boolean(data.status)} stichtag={stichtagText(data.year, wirtschaftsjahr)} />}

      <JahrAbschliessen data={data} jahrName={jahrText(data.year, wirtschaftsjahr)} />

      {data.beschluss && (
        <Gesellschafterbeschluss
          key={data.year}
          year={data.year}
          stichtag={data.stichtag}
          stand={data.beschluss}
          report={report}
          kontenrahmen={data.kontenrahmen}
          blockiert={
            !data.status
              ? "Schließe das Jahr nach der fachlichen Prüfung zuerst ab. Danach lässt sich die Beschlussvorlage erstellen."
              : !data.status.intact
                ? ABSCHLUSS_NICHT_BESTAETIGT
                : blocking.length
                  ? "Die offenen Abschlussfehler sind zuerst zu klären."
                  : null
          }
        />
      )}

      {data.ebilanz && data.elster.mode === "simuliert" && <EricHinweis />}
      {data.ebilanz && <Ebilanz year={data.year} stichtag={data.stichtag} ebilanz={data.ebilanz} setup={data.elster} closed={Boolean(data.status)} />}

      {data.hinterlegung && <Hinterlegung year={data.year} stichtag={data.stichtag} stand={data.hinterlegung} closed={Boolean(data.status)} />}
    </div>
  );
}
