import { periodKey, periodLabel } from "@haben/core";
import { Link, createFileRoute, useNavigate, type LinkProps } from "@tanstack/react-router";
import { z } from "zod/mini";
import { Icon } from "../../components/Icon.tsx";
import { ZeitraumAuswahl, Zeitraumwahl } from "../../components/Zeitraumwahl.tsx";
import { formatDate } from "../../lib/format.ts";
import { siehtSeite } from "../../lib/rollen.ts";
import { tabTitel } from "../../lib/tab-titel.ts";
import { textInAdresse } from "../../lib/text-in-adresse.ts";
import { monatswahl, vorpruefungMonat } from "../../lib/vorpruefung-monat.ts";
import { erledigtes, ohneOffenes, voranmeldungOffen, voranmeldungText } from "../../lib/vorpruefung-text.ts";
import { VORPRUEFUNG_ZIEL_NAME, vorpruefungZiel } from "../../lib/vorpruefung-ziel.ts";
import { getMonatsVorpruefung } from "../../server/functions/vorpruefung.ts";
import type { MonatsVorpruefung } from "../../server/modules/auswertungen/index.ts";

/*
 * Auswertungen › Vorprüfung (#4061): dieselben Hinweise wie an der Voranmeldung, je Monat und auch ohne Voranmeldung. Einen
 * Haken bekommt nur, wozu Haben nichts gemeldet hat; reine Hinweise stehen für sich und halten den Monat nicht offen.
 */

export const Route = createFileRoute("/_app/auswertungen_/vorpruefung")({
  validateSearch: z.object({ monat: z.optional(textInAdresse(z.string())) }),
  loaderDeps: ({ search: { monat } }) => ({ monat }),
  loader: ({ deps }) => getMonatsVorpruefung({ data: vorpruefungMonat(deps.monat) }),
  head: ({ loaderData }) => ({ meta: [{ title: tabTitel(`Vorprüfung ${loaderData ? periodLabel(loaderData.monat) : ""}`) }] }),
  component: VorpruefungPage,
});

type Hinweis = MonatsVorpruefung["hinweise"][number];
type Voranmeldung = NonNullable<MonatsVorpruefung["voranmeldung"]>;

function VorpruefungPage() {
  const data = Route.useLoaderData();
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/auswertungen">Auswertungen</Link> › Vorprüfung
          </div>
          <h1>{periodLabel(data.monat)}</h1>
        </div>
        <div className="actions">
          <Monatswahl monat={data.monat} />
        </div>
      </div>
      {data.stand === "kuenftig" || data.stand === "leer" ? (
        <div className="banner banner-info" role="status">
          <Icon name="info" />
          <span>
            {data.stand === "kuenftig"
              ? `${periodLabel(data.monat)} hat noch nicht begonnen.`
              : `Bis Ende ${periodLabel(data.monat)} gibt es in Haben noch keine Umsätze, Belege oder Rechnungen.`}
          </span>
        </div>
      ) : (
        <Ergebnis data={data} />
      )}
    </>
  );
}

function Ergebnis({ data }: { data: MonatsVorpruefung }) {
  const { user } = Route.useRouteContext();
  const { voranmeldung } = data;
  const offen = data.hinweise.filter((h) => !h.kenntnis);
  const kenntnis = data.hinweise.filter((h) => h.kenntnis);
  const erledigt = erledigtes(data);
  const meldungOffen = voranmeldung && voranmeldungOffen(voranmeldung);
  return (
    <>
      {offen.length === 0 && !meldungOffen ? (
        <div className="banner banner-ok" role="status">
          <Icon name="check" />
          <span>{ohneOffenes(data)}</span>
        </div>
      ) : (
        <section className="card">
          <h2>Noch zu erledigen</h2>
          <ul className="vorpruefung-liste">
            {offen.map((h) => (
              <HinweisZeile key={h.text} hinweis={h} data={data} rolle={user.role} />
            ))}
            {meldungOffen && <VoranmeldungZeile voranmeldung={voranmeldung} rolle={user.role} />}
          </ul>
        </section>
      )}
      {kenntnis.length > 0 && (
        <section className="card">
          <h2>Zur Kenntnis</h2>
          <ul className="vorpruefung-liste">
            {kenntnis.map((h) => (
              <HinweisZeile key={h.text} hinweis={h} data={data} rolle={user.role} />
            ))}
          </ul>
        </section>
      )}
      {erledigt.length > 0 && (
        <section className="card">
          <h2>Erledigt</h2>
          <ul className="vorpruefung-liste vorpruefung-erledigt">
            {erledigt.map((text) => (
              <li key={text}>
                <Icon name="check" size={16} />
                {text}
              </li>
            ))}
          </ul>
        </section>
      )}
      {voranmeldung?.stand === "laeuft" && (
        <p className="small muted" style={{ margin: 0 }}>
          Die Voranmeldung {voranmeldung.bezeichnung} ist erst nach Ablauf des Zeitraums fällig, am {formatDate(voranmeldung.faellig)}.
        </p>
      )}
    </>
  );
}

function Monatswahl({ monat }: { monat: MonatsVorpruefung["monat"] }) {
  const navigate = useNavigate();
  const { optionen, zurueck, vor } = monatswahl(monat);
  const link = (schritt: typeof vor) =>
    schritt && { label: schritt.label, link: { to: "/auswertungen/vorpruefung" as const, search: { monat: schritt.monat } } };
  return (
    <Zeitraumwahl label="Monat wählen" zurueck={link(zurueck)} vor={link(vor)}>
      <ZeitraumAuswahl
        label="Monat"
        wert={periodKey(monat)}
        optionen={optionen}
        onWahl={(key) => void navigate({ to: "/auswertungen/vorpruefung", search: { monat: key } })}
      />
    </Zeitraumwahl>
  );
}

/** Eine Zeile der Liste: Symbol für das Gewicht, Text und, wer die Seite sieht, der Weg dorthin */
function Zeile({ warnung, text, aktion }: { warnung: boolean; text: string; aktion?: { name: string; link: LinkProps } | null }) {
  const inhalt = (
    <>
      <Icon name={warnung ? "alert" : "info"} size={20} />
      <span className="todo-body">{text}</span>
    </>
  );
  return (
    <li className={warnung ? "ist-warnung" : undefined}>
      {aktion ? (
        <Link {...aktion.link} className="todo">
          {inhalt}
          <span className="todo-action">{aktion.name}</span>
        </Link>
      ) : (
        <div className="todo">{inhalt}</div>
      )}
    </li>
  );
}

function HinweisZeile({ hinweis, data, rolle }: { hinweis: Hinweis; data: MonatsVorpruefung; rolle: string }) {
  // Die Steuerberatung sieht die Bank nicht und unter Rechnungen keine Entwürfe
  const erreichbar = siehtSeite(rolle, hinweis.link) && !(rolle === "steuerberatung" && hinweis.link === "/rechnungen");
  const aktion = erreichbar ? { name: VORPRUEFUNG_ZIEL_NAME[hinweis.link], link: vorpruefungZiel(hinweis, data.monat) as LinkProps } : null;
  return <Zeile warnung={hinweis.tone === "warn"} text={hinweis.text} aktion={aktion} />;
}

function VoranmeldungZeile({ voranmeldung, rolle }: { voranmeldung: Voranmeldung; rolle: string }) {
  const link: LinkProps = { to: "/umsatzsteuer/$zeitraum", params: { zeitraum: voranmeldung.key } };
  const erreichbar = siehtSeite(rolle, `/umsatzsteuer/${voranmeldung.key}`);
  return <Zeile warnung text={voranmeldungText(voranmeldung)} aktion={erreichbar ? { name: "Zur Voranmeldung", link } : null} />;
}
