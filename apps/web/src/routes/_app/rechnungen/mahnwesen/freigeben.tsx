import { Link, createFileRoute } from "@tanstack/react-router";
import { ErinnerungenSenden, ErinnerungenTabelle, OHNE_ZUGANG_ID } from "../../../../components/ErinnerungenTeile.tsx";
import { FreigabeFortschritt, FreigabeGruende } from "../../../../components/FreigabeTeile.tsx";
import { NoticeBanner } from "../../../../components/NoticeBanner.tsx";
import { useErinnerungen } from "../../../../components/use-erinnerungen.ts";
import type { ErinnerungsDaten } from "../../../../lib/erinnerungen.ts";
import { tabTitel } from "../../../../lib/tab-titel.ts";
import { getErinnerungen } from "../../../../server/functions/zahlungserinnerung.ts";
import styles from "../../../../styles/freigabe.css?url";

export const Route = createFileRoute("/_app/rechnungen/mahnwesen/freigeben")({
  loader: () => getErinnerungen(),
  head: () => ({ meta: [{ title: tabTitel("Zahlungserinnerungen freigeben") }], links: [{ rel: "stylesheet", href: styles }] }),
  component: ErinnerungenPage,
});

/** Zeile für die Tabelle der Gründe */
const mitGrund = (e: ErinnerungsDaten["angehalten"][number]) => ({ id: e.id, kunde: e.customer, zeile: e.number, grund: e.grund });

function ErinnerungenPage() {
  const daten = Route.useLoaderData();
  const { bereit, angehalten, nichtGesendet, mailBereit, frist, tage } = daten;
  const f = useErinnerungen(daten);
  const busy = f.fortschritt !== null;
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/rechnungen">Rechnungen</Link> › <Link to="/rechnungen/mahnwesen">Mahnwesen</Link>
          </div>
          <h1>Zahlungserinnerungen freigeben</h1>
        </div>
      </div>
      <NoticeBanner notice={f.notice} />
      {f.fortschritt && <FreigabeFortschritt stand={f.fortschritt} bleibt="Was schon gesendet ist, holt Anhalten nicht zurück." onAnhalten={f.anhalten} />}
      {!busy && !mailBereit && bereit.length + nichtGesendet.length > 0 && (
        <div id={OHNE_ZUGANG_ID} className="banner banner-warn">
          <span>
            Zum Senden fehlt ein E-Mail-Zugang.{" "}
            <Link to="/einstellungen" search={{ bereich: "email" }}>
              Einrichten
            </Link>
          </span>
        </div>
      )}
      {f.nichtFreigegeben.length > 0 && !busy && (
        <section className="card" aria-labelledby="erinnerungen-abgelehnt">
          <h2 id="erinnerungen-abgelehnt">Nicht freigegeben ({f.nichtFreigegeben.length})</h2>
          <FreigabeGruende zeilen={f.nichtFreigegeben} />
        </section>
      )}
      {!busy && (
        <section className="card" aria-labelledby="erinnerungen-bereit">
          <h2 id="erinnerungen-bereit">Vorbereitet ({bereit.length})</h2>
          {bereit.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              Zurzeit wartet keine Zahlungserinnerung auf deine Freigabe.
            </p>
          ) : (
            <>
              <ErinnerungenSenden erinnerungen={f.vorbereitet.auswahl} frist={frist} gesperrt={!mailBereit} primaer onSenden={(e) => void f.onSenden(e)} />
              <ErinnerungenTabelle auswahl={f.vorbereitet} />
            </>
          )}
        </section>
      )}
      {!busy && nichtGesendet.length > 0 && (
        <section className="card" aria-labelledby="erinnerungen-gescheitert">
          <h2 id="erinnerungen-gescheitert">Nicht gesendet ({nichtGesendet.length})</h2>
          <ErinnerungenSenden erinnerungen={f.gescheitert.auswahl} gesperrt={!mailBereit} onSenden={(e) => void f.onSenden(e)}>
            <p>Der letzte Versuch ist gescheitert. Es geht dieselbe Erinnerung mit ihrer ursprünglichen Frist hinaus, keine zweite.</p>
          </ErinnerungenSenden>
          <ErinnerungenTabelle auswahl={f.gescheitert} />
        </section>
      )}
      {!busy && angehalten.length > 0 && (
        <section className="card" aria-labelledby="erinnerungen-angehalten">
          <h2 id="erinnerungen-angehalten">Angehalten ({angehalten.length})</h2>
          <FreigabeGruende zeilen={angehalten.map(mitGrund)} />
        </section>
      )}
      <p className="small muted">
        Haben bereitet eine Zahlungserinnerung vor, wenn eine Rechnung {tage} {tage === 1 ? "Tag" : "Tage"} überfällig ist und am Kunden unter „Weitere Angaben“{" "}
        <strong>Zahlungserinnerungen vorbereiten</strong> eingeschaltet ist. Die Zahl der Tage stellst du in den{" "}
        <Link to="/einstellungen" search={{ bereich: "firma" }} hash="company-dunning">
          Einstellungen
        </Link>{" "}
        ein. Weitere Mahnstufen bleiben im <Link to="/rechnungen/mahnwesen">Mahnwesen</Link>.
      </p>
    </>
  );
}
