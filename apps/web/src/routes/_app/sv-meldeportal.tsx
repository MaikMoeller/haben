import { tabTitel } from "../../lib/tab-titel.ts";
import { currentYear, currentMonth, datumText, kalenderjahr } from "@haben/core";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useId } from "react";
import { z } from "zod";
import { Formular } from "../../components/sv-meldeportal/Formular.tsx";
import { Vermerk } from "../../components/sv-meldeportal/Vermerk.tsx";
import { getSvMeldeportal } from "../../server/functions/sv-meldungen.ts";
import styles from "../../styles/auswertungen.css?url";
import { JahrAuswahl, MonatAuswahl, Zeitraumwahl } from "../../components/Zeitraumwahl.tsx";
import { naheJahre, zeitraumSchritt } from "../../lib/jahre.ts";
import { Status } from "../../components/Status.tsx";
import { menueGruppe } from "../../lib/menue-gruppe.ts";
import { NewTabLink } from "../../components/NewTabLink.tsx";

/*
 * Personal › SV-Meldeportal: Ausfüllliste je Monat (docs/lohn-plan.md, PR 6). Beitragsnachweise je Einzugsstelle und
 * DEÜV-Meldungen je Person, Feld für Feld wie im SV-Meldeportal, dazu der Vermerk „im Portal abgegeben“. Haben
 * übermittelt nichts an die Sozialversicherung; das Portal verbietet automatisches Befüllen.
 */

export const Route = createFileRoute("/_app/sv-meldeportal")({
  validateSearch: z.object({ jahr: z.number().int().min(2000).max(2100).optional(), monat: z.number().int().min(1).max(12).optional() }),
  loaderDeps: ({ search }) => ({ jahr: search.jahr ?? currentYear(), monat: search.monat ?? currentMonth().month }),
  loader: ({ deps }) => getSvMeldeportal({ data: { year: deps.jahr, month: deps.monat } }),
  head: () => ({ meta: [{ title: tabTitel("SV-Meldeportal") }], links: [{ rel: "stylesheet", href: styles }] }),
  component: SvMeldeportalPage,
});

type Data = Awaited<ReturnType<typeof getSvMeldeportal>>;
type Nachweis = Data["beitragsnachweise"][number];
type Meldung = Data["meldungen"][number];

/** Monat im Seitenkopf: Monat und Jahr zur Auswahl, die Pfeile blättern nach Monaten, auch über den Jahreswechsel */
function MonatWahl({ data }: { data: Data }) {
  const navigate = useNavigate();
  const zeitraum = { jahr: data.jahr, code: data.monat };
  const zurueck = zeitraumSchritt(zeitraum, -1);
  const vor = zeitraumSchritt(zeitraum, 1);
  const gehe = (jahr: number, monat: number) => navigate({ to: "/sv-meldeportal", search: { jahr, monat } });
  return (
    <div className="actions">
      <Zeitraumwahl
        label="Monat wählen"
        zurueck={zurueck ? { label: zurueck.label, link: { to: "/sv-meldeportal", search: { jahr: zurueck.ziel.jahr, monat: zurueck.ziel.code } } } : null}
        vor={vor ? { label: vor.label, link: { to: "/sv-meldeportal", search: { jahr: vor.ziel.jahr, monat: vor.ziel.code } } } : null}
      >
        <MonatAuswahl monat={data.monat} onWahl={(monat) => void gehe(data.jahr, monat)} />
        <JahrAuswahl jahr={data.jahr} jahre={naheJahre(data.jahr, kalenderjahr(data.heute))} onWahl={(jahr) => void gehe(jahr, data.monat)} />
      </Zeitraumwahl>
    </div>
  );
}

function Hinweise({ hinweise }: { hinweise: string[] }) {
  if (hinweise.length === 0) return null;
  return (
    <div className="banner banner-info" role="note">
      <ul style={{ margin: 0, paddingLeft: 20 }}>
        {hinweise.map((h) => (
          <li key={h}>{h}</li>
        ))}
      </ul>
    </div>
  );
}

function AbgabeStatus({ abgegeben, geaendert }: { abgegeben: boolean; geaendert: boolean }) {
  // Seit der Abgabe geändert: Die Meldung im Portal stimmt nicht mehr
  if (geaendert)
    return (
      <Status tone="danger" emphasis="urgent">
        Geändert seit Abgabe
      </Status>
    );
  return abgegeben ? (
    <Status tone="ok">Abgegeben</Status>
  ) : (
    <Status tone="warn" emphasis="notice">
      Offen
    </Status>
  );
}

function NachweisKarte({ b, heute }: { b: Nachweis; heute: string }) {
  const headingId = useId();
  return (
    <section className="card stack" aria-labelledby={headingId}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "baseline" }}>
        <h3 id={headingId} style={{ margin: 0 }}>
          {b.titel}
        </h3>
        <AbgabeStatus abgegeben={b.stand.abgegeben} geaendert={b.stand.geaendert} />
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Im Portal: {b.formular}. Übermitteln bis {datumText(b.termine.nachweisBis)} (liegt am {datumText(b.termine.nachweisVorliegen)} um 0 Uhr vor), Beiträge
        fällig am {datumText(b.termine.faelligkeit)}.{b.personen.length > 0 ? ` Enthalten: ${b.personen.join(", ")}.` : ""}
      </p>
      <Hinweise hinweise={b.hinweise} />
      <Formular abschnitte={b.abschnitte} />
      <Vermerk gegenstand={b.gegenstand} titel={b.titel} stand={b.stand} heute={heute} />
    </section>
  );
}

function MeldungKarte({ m, heute }: { m: Meldung; heute: string }) {
  const headingId = useId();
  return (
    <section className="card stack" aria-labelledby={headingId}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "baseline" }}>
        <h3 id={headingId} style={{ margin: 0 }}>
          {m.titel}
        </h3>
        <AbgabeStatus abgegeben={m.stand.abgegeben} geaendert={m.stand.geaendert} />
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Im Portal: {m.formular}.{m.frist ? ` Frist: ${datumText(m.frist)}.` : ""}
        {!m.vollstaendig && " Es fehlen Pflichtangaben. Bitte prüfe die Hinweise und die leeren Felder."}
      </p>
      <Hinweise hinweise={m.hinweise} />
      <Formular abschnitte={m.abschnitte} />
      <Vermerk gegenstand={m.gegenstand} titel={m.titel} stand={m.stand} heute={heute} />
    </section>
  );
}

function OffenAnderswo({ data }: { data: Data }) {
  if (data.offenAnderswo.length === 0) return null;
  return (
    <section className="card stack" aria-labelledby="offen-heading">
      <h2 id="offen-heading" style={{ margin: 0 }}>
        Offene Meldungen aus anderen Monaten
      </h2>
      <ul style={{ margin: 0, paddingLeft: 20 }}>
        {data.offenAnderswo.map((o) => (
          <li key={o.gegenstand}>
            <Link to="/sv-meldeportal" search={{ jahr: o.jahr, monat: o.monat }}>
              {o.titel}
            </Link>{" "}
            <span className="small muted">Frist {datumText(o.frist)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Ohne Mitarbeiter fehlt der Menüpunkt; wer die Seite trotzdem aufruft, bekommt den Weg zu Lohn */
function OhneMitarbeiter() {
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/sv-meldeportal")}</div>
          <h1>SV-Meldeportal</h1>
        </div>
      </div>
      <div className="banner banner-info" role="note">
        <p style={{ margin: 0 }}>
          Noch kein Mitarbeiter angelegt. Beitragsnachweise und Meldungen entstehen aus den Abrechnungen; lege den ersten Mitarbeiter unter{" "}
          <Link to="/lohn">Lohn</Link> an.
        </p>
      </div>
    </>
  );
}

function FruehereVermerke({ data }: { data: Data }) {
  if (!data.fruehereVermerke.length) return null;
  return (
    <section className="stack" aria-labelledby="fruehere-vermerke">
      <h2 id="fruehere-vermerke" style={{ margin: 0 }}>
        Weitere Abgaben im {data.name}
      </h2>
      <ul style={{ margin: 0, paddingLeft: 20 }}>
        {data.fruehereVermerke.map((v) => (
          <li key={v.id}>
            {datumText(v.datum)} · {v.titel}
            {v.zurueckgenommenAm && ` · Vermerk zurückgenommen am ${datumText(v.zurueckgenommenAm)}`}
            {v.notiz && ` · ${v.notiz}`}
            {v.protokollDateiname && (
              <>
                {" "}
                · <NewTabLink href={`/api/sv-protokoll/${v.id}`}>Protokoll {v.protokollDateiname}</NewTabLink>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function SvMeldeportalPage() {
  const { hatMitarbeiter } = Route.useRouteContext();
  const data = Route.useLoaderData();
  if (!hatMitarbeiter) return <OhneMitarbeiter />;
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/sv-meldeportal")}</div>
          <h1>SV-Meldeportal {data.name}</h1>
        </div>
        <MonatWahl data={data} />
      </div>
      <div className="stack" style={{ gap: 24 }}>
        <div className="banner banner-danger" role="note">
          <p style={{ margin: 0 }}>
            <strong>Haben übermittelt nicht an die Sozialversicherung.</strong> Beitragsnachweise und Meldungen für Minijobs gibst du selbst im{" "}
            <NewTabLink href="https://info.sv-meldeportal.de/">SV-Meldeportal</NewTabLink> ab. Das Portal kennt keinen Import und verbietet automatisches
            Befüllen; deshalb steht hier jedes Feld zum Abtippen, in der Reihenfolge des Formulars. Danach vermerkst du die Abgabe mit Datum und hängst das
            Protokoll an.
          </p>
        </div>
        <p className="muted small" style={{ margin: 0, maxWidth: 760 }}>
          Tipp: Mit aktiviertem Online-Speicher legst du Firma und Mitarbeiter einmal im Portal an; der Stammdaten-Assistent füllt dann Name, Anschrift und
          Versicherungsnummer, und du tippst je Monat nur noch die Beträge. Die Betriebsnummer deiner Firma nimmt das Portal aus deinen Firmen-Basisdaten.
          Grundlage sind die festgeschriebenen Abrechnungen unter <Link to="/lohn">Lohn</Link>.
        </p>
        {data.ohneSv.length > 0 && (
          <p className="small muted" style={{ margin: 0 }}>
            Ohne Meldungen und Beitragsnachweis: {data.ohneSv.join(", ")} (Gesellschafter-Geschäftsführer ohne Sozialversicherungspflicht).
          </p>
        )}
        <OffenAnderswo data={data} />
        <section className="stack" aria-labelledby="nachweis-heading">
          <h2 id="nachweis-heading" style={{ margin: 0 }}>
            Beitragsnachweise {data.name}
          </h2>
          {data.beitragsnachweise.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              Für diesen Monat gibt es keinen Beitragsnachweis für Minijobs.
            </p>
          ) : (
            data.beitragsnachweise.map((b) => <NachweisKarte key={b.gegenstand} b={b} heute={data.heute} />)
          )}
        </section>
        <section className="stack" aria-labelledby="meldungen-heading">
          <h2 id="meldungen-heading" style={{ margin: 0 }}>
            Meldungen {data.name}
          </h2>
          {data.meldungen.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              Keine An-, Ab- oder Jahresmeldung mit Anlass in diesem Monat.
            </p>
          ) : (
            data.meldungen.map((m) => <MeldungKarte key={m.gegenstand} m={m} heute={data.heute} />)
          )}
        </section>
        <FruehereVermerke data={data} />
      </div>
    </>
  );
}
