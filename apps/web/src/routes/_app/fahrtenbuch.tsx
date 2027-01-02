import {
  bwaZeitraumText,
  formatKm,
  formatPercent,
  imZeitraum,
  isKapitalgesellschaft,
  TRIP_KIND_LABEL,
  tripLogCovered,
  type TripLogSummary,
  type WirtschaftsjahrEinstellung,
  type Zeitraum,
} from "@haben/core";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type ComponentProps, type ReactNode, useRef, useState } from "react";
import { FreierZeitraum } from "../../components/FreierZeitraum.tsx";
import { zeitraeume } from "../../components/Ledger.tsx";
import { MoreActionsMenu } from "../../components/MoreActionsMenu.tsx";
import { NewTabLink } from "../../components/NewTabLink.tsx";
import { NoticeBanner } from "../../components/NoticeBanner.tsx";
import { JahrAuswahl, ZeitraumAuswahl, Zeitraumwahl } from "../../components/Zeitraumwahl.tsx";
import { bwaJahr } from "../../lib/bwa-auswahl.ts";
import { fahrtenbuchDateiAdresse, type FahrtenbuchSuche, fahrtenbuchSuche, type FahrtenbuchWahl, fahrtenbuchWahl } from "../../lib/fahrtenbuch.ts";
import { meldungMitFokus } from "../../lib/fokus-woanders.ts";
import { artZuCode, codeZuArt, HOECHSTENS_JAHRE, laufendesJahr, naheJahre, zeitraumSchritt } from "../../lib/jahre.ts";
import { menueGruppe } from "../../lib/menue-gruppe.ts";
import { tabTitel } from "../../lib/tab-titel.ts";
import { useAction } from "../../lib/use-action.ts";
import { archiveVehicleFn, getFahrtenbuch } from "../../server/functions/fahrtenbuch.ts";
import styles from "../../styles/auswertungen.css?url";
import { type FahrtEingabe, fahrtAusLuecke, neueFahrt } from "./-fahrtenbuch-eingabe.ts";
import { FahrtDialog } from "./-fahrtenbuch-fahrt.tsx";
import { type Data, type Fahrzeug, FahrzeugDialog, FahrzeugKarte } from "./-fahrtenbuch-fahrzeug.tsx";
import { anteilHinweis } from "./-fahrtenbuch-hinweis.ts";
import { FahrtenListe } from "./-fahrtenbuch-liste.tsx";
import { PrivatanteilKarte } from "./-fahrtenbuch-privatanteil.tsx";
import { PrivatanteilDialog } from "./-fahrtenbuch-privatanteil-dialog.tsx";

/*
 * Fahrtenbuch (#1092): Fahrten und Kilometerstände je Fahrzeug, Kilometer je Art und betrieblicher Anteil im gewählten Zeitraum,
 * Export als CSV und PDF, beim betrieblichen Fahrzeug der Privatanteil. Fahrzeug und Zeitraum stehen in der Adresse
 * (lib/fahrtenbuch.ts).
 */

export const Route = createFileRoute("/_app/fahrtenbuch")({
  validateSearch: fahrtenbuchSuche,
  loaderDeps: ({ search }) => search,
  loader: ({ deps, context }) => {
    const { jahr, zeitraum } = fahrtenbuchWahl(deps, context.wirtschaftsjahrBeginn);
    return getFahrtenbuch({ data: { vehicleId: deps.fahrzeug, year: jahr, zeitraum } });
  },
  head: () => ({ meta: [{ title: tabTitel("Fahrtenbuch") }], links: [{ rel: "stylesheet", href: styles }] }),
  component: FahrtenbuchPage,
});

const DOKU = "https://haben.app/fahrtenbuch.html";

type Neu = (s: Partial<FahrtenbuchSuche>) => void;

function ZeitraumImKopf({
  wahl: { jahr, art, zeitraum },
  wj,
  suche,
  neu,
}: {
  wahl: FahrtenbuchWahl;
  wj: WirtschaftsjahrEinstellung;
  suche: FahrtenbuchSuche;
  neu: Neu;
}) {
  const frei = art === "frei";
  const ziel = (schritt: 1 | -1) => {
    const s = frei ? null : zeitraumSchritt({ jahr, code: artZuCode(art) }, schritt, wj);
    return s && { label: s.label, link: { to: "/fahrtenbuch" as const, search: { ...suche, jahr: s.ziel.jahr, zeitraum: codeZuArt(s.ziel.code) } } };
  };
  return (
    <Zeitraumwahl label="Zeitraum wählen" zurueck={ziel(-1)} vor={ziel(1)}>
      <ZeitraumAuswahl
        label="Zeitraum"
        wert={art}
        optionen={[...zeitraeume(jahr, wj.beginnMonat), { value: "frei", label: "Von–bis" }]}
        onWahl={(wert) => neu({ jahr, zeitraum: wert, von: wert === "frei" ? zeitraum.von : undefined, bis: wert === "frei" ? zeitraum.bis : undefined })}
      />
      <JahrAuswahl jahr={jahr} jahre={naheJahre(jahr, laufendesJahr(wj.beginnMonat))} wj={wj} disabled={frei} onWahl={(j) => neu({ jahr: j, zeitraum: art })} />
    </Zeitraumwahl>
  );
}

function Kennzahl({ label, wert, hinweis }: { label: string; wert: string; hinweis?: string | undefined }) {
  return (
    <div className="card">
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{wert}</div>
      {hinweis && <div className="small muted">{hinweis}</div>}
    </div>
  );
}

function Kennzahlen({ summary: { km, unrecorded, commuteIsBusiness, business, total, businessShare } }: { summary: TripLogSummary }) {
  return (
    <div className="grid-5">
      <Kennzahl
        label="Betrieblicher Anteil"
        wert={businessShare === null ? "–" : formatPercent(businessShare)}
        hinweis={businessShare === null ? undefined : `${formatKm(business)} von ${formatKm(total)}`}
      />
      <Kennzahl label="Betriebliche Fahrten" wert={formatKm(km.betrieblich)} />
      <Kennzahl label="Wege zur Betriebsstätte" wert={formatKm(km.betriebsstaette)} hinweis={`zählen als ${commuteIsBusiness ? "" : "nicht "}betrieblich`} />
      <Kennzahl label="Privatfahrten" wert={formatKm(km.privat)} />
      <Kennzahl label="Ohne Aufzeichnung" wert={formatKm(unrecorded)} hinweis="zählen als nicht betrieblich" />
    </div>
  );
}

/** Titel mit Zeitraum, dessen Auswahl, die Downloads und der Knopf zum Eintragen; ohne Fahrzeug nur das Anlegen */
function Seitenkopf({
  fahrzeug,
  zeitraumText,
  auswahl,
  wahl,
  onFahrt,
  onAnlegen,
}: {
  fahrzeug: Fahrzeug | null;
  zeitraumText: string;
  auswahl: ReactNode;
  wahl: FahrtenbuchWahl;
  onFahrt: () => void;
  onAnlegen: () => void;
}) {
  return (
    <div className="page-head">
      <div>
        <div className="eyebrow">{menueGruppe("/fahrtenbuch")}</div>
        <h1>Fahrtenbuch{fahrzeug && ` ${zeitraumText}`}</h1>
      </div>
      <div className="actions">
        {fahrzeug ? (
          <>
            {auswahl}
            <a className="btn" href={fahrtenbuchDateiAdresse("csv", fahrzeug.id, wahl)} download>
              CSV
            </a>
            <a className="btn" href={fahrtenbuchDateiAdresse("pdf", fahrzeug.id, wahl)} download>
              PDF
            </a>
            {!fahrzeug.archived && (
              <button type="button" className="btn btn-primary" onClick={onFahrt}>
                Fahrt eintragen
              </button>
            )}
            <MoreActionsMenu
              label="Aktionen für das Fahrtenbuch"
              items={[{ key: "csv", label: "CSV importieren", href: `/csv-import?art=fahrten&fahrzeug=${fahrzeug.id}` }]}
            />
          </>
        ) : (
          <button type="button" className="btn btn-primary" onClick={onAnlegen}>
            Fahrzeug anlegen
          </button>
        )}
      </div>
    </div>
  );
}

function OhneFahrzeug({ onAnlegen }: { onAnlegen: () => void }) {
  return (
    <section className="card" aria-label="Fahrzeuge">
      <p className="muted" style={{ margin: 0 }}>
        Hier stehen die Fahrten je Fahrzeug, egal ob es dir privat gehört oder dem Betrieb. Leg zuerst das Fahrzeug an, dann trägst du den Kilometerstand und
        die Fahrten ein.
      </p>
      <button type="button" className="btn btn-primary" style={{ alignSelf: "flex-start" }} onClick={onAnlegen}>
        Fahrzeug anlegen
      </button>
    </section>
  );
}

/** Offener Dialog: Fahrt mit ihren Vorgaben, ein Fahrzeug (null: neu) oder der Privatanteil */
type Dialog = { art: "fahrt"; start: FahrtEingabe } | { art: "fahrzeug"; fahrzeug: Fahrzeug | null } | { art: "privatanteil" } | null;

function Hinweis({ text }: { text: string | null }) {
  return (
    text && (
      <div className="banner banner-info" role="note">
        <span>
          {text} <NewTabLink href={DOKU}>Mehr dazu</NewTabLink>
        </span>
      </div>
    )
  );
}

/** Dialog, Meldung und was nach dem Speichern passiert: Liste neu laden, Dialog schließen, Ergebnis nennen */
function useFahrtenbuchAktionen(zeitraum: Zeitraum) {
  const navigate = Route.useNavigate();
  const router = useRouter();
  const archive = useServerFn(archiveVehicleFn);
  const { busy, notice, setNotice, run } = useAction();
  const [dialog, setDialog] = useState<Dialog>(null);
  const ausloeser = useRef<Element | null>(null);

  function oeffnen(neu: NonNullable<Dialog>) {
    ausloeser.current = document.activeElement;
    setDialog(neu);
  }

  /** sync: erst die neue Liste, dann schließt der Dialog und die Meldung erscheint */
  const neuLaden = () => router.invalidate({ sync: true });

  /**
   * Der Fokus geht zurück auf den Knopf, der den Dialog geöffnet hat; fehlt der danach, etwa an einer gefüllten Lücke, auf die
   * Meldung (DESIGN.md, Gesperrte Knöpfe)
   */
  async function dialogFertig(text: string) {
    await neuLaden();
    setDialog(null);
    // Safari gibt einem angeklickten Knopf keinen Fokus, gemerkt ist dann body oder <main>
    const zurueck = ausloeser.current?.isConnected && !ausloeser.current.matches("body, main");
    setNotice({ tone: "ok", text, ...(zurueck ? {} : { fokus: true }) });
  }

  /** Der Knopf „Stornieren“ ist jetzt weg; wer schon woanders arbeitet, bleibt dort */
  async function storniert(meldung = "Eintrag storniert.") {
    await neuLaden();
    setNotice(meldungMitFokus(meldung, null));
  }

  async function fahrtEingetragen({ kind, startDate }: FahrtEingabe) {
    const text = `${TRIP_KIND_LABEL[kind]} eingetragen.`;
    await dialogFertig(imZeitraum(zeitraum, startDate) ? text : `${text} Das Datum liegt außerhalb des gezeigten Zeitraums.`);
  }

  async function fahrzeugGespeichert(fahrzeug: string, text: string) {
    await navigate({ search: (prev) => ({ ...prev, fahrzeug }) });
    await dialogFertig(text);
  }

  function archivieren({ id, archived }: Fahrzeug) {
    void run(async () => {
      await archive({ data: { id, archived: !archived } });
      await neuLaden();
      setNotice({ tone: "ok", text: archived ? "Fahrzeug wiederhergestellt." : "Fahrzeug archiviert. Seine Fahrten bleiben in Auswertung und Export." });
    });
  }

  const schliessen = () => setDialog(null);
  return { busy, notice, run, dialog, oeffnen, schliessen, storniert, dialogFertig, fahrtEingetragen, fahrzeugGespeichert, archivieren };
}

function FahrtenbuchPage() {
  const { vehicles, vehicle, log, privateUse, references, contacts, today, zeitraum } = Route.useLoaderData();
  const { rechtsform, wirtschaftsjahrBeginn, wirtschaftsjahr } = Route.useRouteContext();
  const suche = Route.useSearch();
  const navigate = Route.useNavigate();
  const { busy, notice, run, dialog, oeffnen, schliessen, storniert, ...danach } = useFahrtenbuchAktionen(zeitraum);
  const wahl = fahrtenbuchWahl(suche, wirtschaftsjahrBeginn);
  const neu: Neu = (s) => void navigate({ search: (prev) => ({ ...prev, ...s }) });
  const zeitraumText = bwaZeitraumText(zeitraum);
  const fahrzeugAnlegen = () => oeffnen({ art: "fahrzeug", fahrzeug: null });
  const fahrtEintragen = () => oeffnen({ art: "fahrt", start: neueFahrt(vehicle?.last ?? null, today) });
  return (
    <>
      <Seitenkopf
        fahrzeug={vehicle}
        zeitraumText={zeitraumText}
        auswahl={<ZeitraumImKopf wahl={wahl} wj={wirtschaftsjahr} suche={suche} neu={neu} />}
        wahl={wahl}
        onFahrt={fahrtEintragen}
        onAnlegen={fahrzeugAnlegen}
      />
      {vehicle && wahl.art === "frei" && (
        <FreierZeitraum
          zeitraum={wahl.zeitraum}
          hoechstensJahre={HOECHSTENS_JAHRE}
          folgtAdresse
          onChange={(z) => neu({ ...z, zeitraum: "frei", jahr: bwaJahr(z.bis, wirtschaftsjahrBeginn) })}
        />
      )}
      <p className="muted small" style={{ margin: 0, maxWidth: 760 }}>
        Das Fahrtenbuch zeigt, wie viel du betrieblich fährst. Trag jede Fahrt gleich ein, mit Kilometerstand zu Beginn und am Ende.
      </p>
      <NoticeBanner notice={notice} />
      {vehicle && log ? (
        <>
          <FahrzeugKarte
            fahrzeuge={vehicles}
            fahrzeug={vehicle}
            busy={busy}
            onWahl={(id) => neu({ fahrzeug: id })}
            onNeu={fahrzeugAnlegen}
            onBearbeiten={() => oeffnen({ art: "fahrzeug", fahrzeug: vehicle })}
            onArchivieren={() => danach.archivieren(vehicle)}
          />
          <Kennzahlen summary={log.summary} />
          <Hinweis text={anteilHinweis(vehicle.assignment, log.summary, rechtsform)} />
          {privateUse && (
            <PrivatanteilKarte overview={privateUse} busy={busy} run={run} onStorniert={storniert} onBuchen={() => oeffnen({ art: "privatanteil" })} />
          )}
          <Eintraege
            log={log}
            zeitraumText={zeitraumText}
            busy={busy}
            run={run}
            onStorniert={storniert}
            onFahrt={vehicle.archived ? null : fahrtEintragen}
            onLuecke={vehicle.archived ? null : (luecke) => oeffnen({ art: "fahrt", start: fahrtAusLuecke(luecke, today) })}
          />
        </>
      ) : (
        <OhneFahrzeug onAnlegen={fahrzeugAnlegen} />
      )}
      {dialog?.art === "fahrt" && vehicle && (
        <FahrtDialog
          start={dialog.start}
          fahrzeug={vehicle}
          contacts={contacts}
          heute={today}
          wegBetrieblich={!isKapitalgesellschaft(rechtsform)}
          onClose={schliessen}
          onDone={danach.fahrtEingetragen}
        />
      )}
      {dialog?.art === "privatanteil" && vehicle && privateUse && (
        <PrivatanteilDialog fahrzeug={vehicle} overview={privateUse} onClose={schliessen} onDone={danach.dialogFertig} />
      )}
      {dialog?.art === "fahrzeug" && (
        <FahrzeugDialog fahrzeug={dialog.fahrzeug} references={references} onClose={schliessen} onDone={danach.fahrzeugGespeichert} />
      )}
    </>
  );
}

/** Einträge und Lücken des Zeitraums; onFahrt und onLuecke sind bei einem archivierten Fahrzeug null */
function Eintraege({
  log: { entries, summary },
  zeitraumText,
  onFahrt,
  ...liste
}: Pick<ComponentProps<typeof FahrtenListe>, "busy" | "run" | "onStorniert" | "onLuecke"> & {
  log: NonNullable<Data["log"]>;
  zeitraumText: string;
  onFahrt: (() => void) | null;
}) {
  const aufgezeichnet = tripLogCovered(summary);
  return (
    <section className="card" aria-labelledby="fahrten-heading">
      <h2 id="fahrten-heading">Einträge {zeitraumText}</h2>
      {aufgezeichnet && (
        <p className="small muted" style={{ margin: 0 }}>
          {aufgezeichnet}
        </p>
      )}
      {entries.length === 0 && summary.gaps.length === 0 ? <Leer onFahrt={onFahrt} /> : <FahrtenListe entries={entries} gaps={summary.gaps} {...liste} />}
    </section>
  );
}

function Leer({ onFahrt }: { onFahrt: (() => void) | null }) {
  return (
    <>
      <p className="muted" style={{ margin: 0 }}>
        Keine Einträge in diesem Zeitraum.{onFahrt && " Beginn mit der ersten Fahrt oder mit der Art „Nur Kilometerstand“; ab da zählt jeder Kilometer."}
      </p>
      {onFahrt && (
        <button type="button" className="btn btn-primary" style={{ alignSelf: "flex-start" }} onClick={onFahrt}>
          Fahrt eintragen
        </button>
      )}
    </>
  );
}
