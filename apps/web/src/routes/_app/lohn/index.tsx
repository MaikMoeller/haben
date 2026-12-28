import { tabTitel } from "../../../lib/tab-titel.ts";
import { currentYear, currentMonth, BESCHAEFTIGUNGSARTEN, formatEuro, isKapitalgesellschaft, monatsgrenzen } from "@haben/core";
import { Link, createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useId, useState, type FormEvent } from "react";
import { z } from "zod";
import { AbrechnungKarte } from "../../../components/lohn/AbrechnungKarte.tsx";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { formatDate } from "../../../lib/format.ts";
import { useAction } from "../../../lib/use-action.ts";
import { abrechnenFn, getLohn } from "../../../server/functions/lohn.ts";
import { getLohnTransfer } from "../../../server/functions/sepa.ts";
import { LohnZahlungen } from "../../../components/lohn/LohnZahlungen.tsx";
import styles from "../../../styles/auswertungen.css?url";
import { Field } from "../../../components/Field.tsx";
import { JahrAuswahl, MonatAuswahl, Zeitraumwahl } from "../../../components/Zeitraumwahl.tsx";
import { IM_KALENDERJAHR, naheJahre, zeitraumSchritt } from "../../../lib/jahre.ts";
import { Icon } from "../../../components/Icon.tsx";
import { menueGruppe } from "../../../lib/menue-gruppe.ts";
import { DatumFeld } from "../../../components/DatumFeld.tsx";
import { nachPruefung } from "../../../lib/felder-pruefen.ts";

/*
 * Personal › Lohn: Mitarbeiter und die Abrechnung eines Monats. Haben rechnet Lohnsteuer und Sozialversicherung, hält
 * die Abrechnung fest, bucht sie und gibt Entgeltabrechnung und Lohnkonto aus.
 */

export const Route = createFileRoute("/_app/lohn/")({
  validateSearch: z.object({ jahr: z.number().int().min(2000).max(2100).optional(), monat: z.number().int().min(1).max(12).optional() }),
  loaderDeps: ({ search }) => ({ jahr: search.jahr ?? currentYear(), monat: search.monat ?? currentMonth().month }),
  loader: async ({ deps }) => {
    const data = { year: deps.jahr, month: deps.monat };
    const [lohn, zahlungen] = await Promise.all([getLohn({ data }), getLohnTransfer({ data })]);
    return { ...lohn, zahlungen };
  },
  head: () => ({ meta: [{ title: tabTitel("Lohn") }], links: [{ rel: "stylesheet", href: styles }] }),
  component: LohnPage,
});

type Data = Awaited<ReturnType<typeof getLohn>> & { zahlungen: Awaited<ReturnType<typeof getLohnTransfer>> };
type Zeile = Data["monat"]["zeilen"][number];

/** Monat im Seitenkopf: Monat und Jahr zur Auswahl, die Pfeile blättern nach Monaten, auch über den Jahreswechsel */
function MonatWahl({ data }: { data: Data }) {
  const navigate = useNavigate();
  const zeitraum = { jahr: data.monat.year, code: data.monat.month };
  const zurueck = zeitraumSchritt(zeitraum, -1, IM_KALENDERJAHR);
  const vor = zeitraumSchritt(zeitraum, 1, IM_KALENDERJAHR);
  const gehe = (jahr: number, monat: number) => navigate({ to: "/lohn", search: { jahr, monat } });
  return (
    <div className="actions">
      <Zeitraumwahl
        label="Monat wählen"
        zurueck={zurueck ? { label: zurueck.label, link: { to: "/lohn", search: { jahr: zurueck.ziel.jahr, monat: zurueck.ziel.code } } } : null}
        vor={vor ? { label: vor.label, link: { to: "/lohn", search: { jahr: vor.ziel.jahr, monat: vor.ziel.code } } } : null}
      >
        <MonatAuswahl monat={data.monat.month} onWahl={(monat) => void gehe(data.monat.year, monat)} />
        <JahrAuswahl jahr={data.monat.year} jahre={naheJahre(data.monat.year)} onWahl={(jahr) => void gehe(jahr, data.monat.month)} />
      </Zeitraumwahl>
    </div>
  );
}

function Abrechnen({ data }: { data: Data }) {
  const router = useRouter();
  const abrechnen = useServerFn(abrechnenFn);
  const { busy, notice, setNotice, run } = useAction();
  const { year, month } = data.monat;
  const [zahltag, setZahltag] = useState(data.monat.zahltag ?? monatsgrenzen(year, month).letzter);
  const intern = data.monat.zeilen.filter((z) => z.employee.art !== "beschaeftigt");
  const offen = intern.filter((z) => !z.hatAktiveAbrechnung).length;

  if (!intern.length && data.monat.zeilen.length) return null;

  function absenden(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const r = await abrechnen({ data: { year, month, zahltag } });
      await router.invalidate();
      const fehler = r.fehler.map((f) => `${f.name}: ${f.meldung}`).join(" ");
      setNotice(
        r.fehler.length > 0
          ? { tone: "danger", text: `${r.angelegt} Entwürfe angelegt. Nicht abgerechnet: ${fehler}` }
          : { tone: "ok", text: r.angelegt === 1 ? "Ein Entwurf angelegt." : `${r.angelegt} Entwürfe angelegt.` },
      );
    });
  }

  return (
    <section className="card stack" aria-labelledby="abrechnen-heading">
      <h2 id="abrechnen-heading" style={{ margin: 0 }}>
        {data.monat.name} abrechnen
      </h2>
      {/* Was fehlt, ist eine Warnung mit Symbol, über der Knopfzeile (DESIGN.md, Status und Gesperrte Knöpfe) */}
      {!data.monat.bundesland && (
        <div className="banner" role="note">
          <Icon name="alert" />
          <span>
            In den{" "}
            <Link to="/einstellungen" search={{ bereich: "firma" }}>
              Firmendaten
            </Link>{" "}
            fehlt das Bundesland; davon hängen Kirchensteuer und Pflegeversicherung ab.
          </span>
        </div>
      )}
      <form noValidate className="actions" style={{ alignItems: "end" }} onSubmit={nachPruefung(absenden)} aria-label={`${data.monat.name} abrechnen`}>
        <Field label="Zahltag">{(control) => <DatumFeld {...control} value={zahltag} onChange={(wert) => setZahltag(wert)} required />}</Field>
        <button type="submit" className="btn btn-primary" disabled={busy || data.employees.length === 0}>
          Monat abrechnen
        </button>
      </form>
      <p className="small muted" style={{ margin: 0 }}>
        {offen > 0 ? `${offen} von ${intern.length} ohne Abrechnung. ` : ""}
        Legt die fehlenden Entwürfe für die interne Abrechnung an. Prüfe jeden Entwurf, sieh dir das PDF an und schreib ihn fest.
      </p>
      <NoticeBanner notice={notice} />
    </section>
  );
}

function MitarbeiterMonat({ zeile }: { zeile: Zeile }) {
  const headingId = useId();
  const { employee, payslips, vorschau } = zeile;
  return (
    <section className="card stack" aria-labelledby={headingId}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "baseline" }}>
        <h2 id={headingId} style={{ margin: 0 }}>
          {employee.name}
        </h2>
        <span className="small muted">
          Nr. {employee.personalnummer} · {BESCHAEFTIGUNGSARTEN[employee.art]}
        </span>
      </div>
      {employee.art === "beschaeftigt" && !payslips.some((p) => p.lockedAt && !p.storno) && (
        <p className="banner banner-info" role="note">
          Bitte extern abrechnen lassen. Unter{" "}
          <Link to="/lohn/mitarbeiter/$id" params={{ id: employee.id }}>
            Kein Lohn in Haben
          </Link>{" "}
          kannst du den Zeitraum vermerken.
        </p>
      )}
      {vorschau && !vorschau.ok && (
        <div className="banner banner-danger" role="note">
          Nicht abrechenbar (
          {vorschau.grund === "nicht-unterstuetzt" ? "nicht unterstützt" : vorschau.grund === "nicht-hinterlegt" ? "nicht hinterlegt" : "ungültig"}):{" "}
          {vorschau.meldung}
        </div>
      )}
      {vorschau?.ok && (
        <p className="small muted" style={{ margin: 0 }}>
          Noch nicht abgerechnet; voraussichtlich {formatEuro(vorschau.brutto)} brutto, {formatEuro(vorschau.netto)} netto.
        </p>
      )}
      {payslips.map((p, i) => <AbrechnungKarte key={p.id} p={p} nummer={i + 1} name={employee.name} />).reverse()}
    </section>
  );
}

function MitarbeiterListe({ data }: { data: Data }) {
  // Einen Gesellschafter-Geschäftsführer gibt es nur in GmbH und UG
  const gesellschaft = isKapitalgesellschaft(Route.useRouteContext().rechtsform);
  const jahr = data.monat.year;
  return (
    <section className="card stack" aria-labelledby="mitarbeiter-heading">
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <h2 id="mitarbeiter-heading" style={{ margin: 0 }}>
          Mitarbeiter
        </h2>
        <div className="actions">
          <Link to="/lohn/bescheinigung/$jahr" params={{ jahr: String(jahr) }} className="btn">
            Lohnsteuerbescheinigungen {jahr}
          </Link>
          <Link to="/lohn/mitarbeiter/neu" className="btn">
            Mitarbeiter anlegen
          </Link>
        </div>
      </div>
      {data.employees.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          Noch keine Mitarbeiter. Den ersten legst du mit „Mitarbeiter anlegen“ an, danach rechnest du jeden Monat mit „Monat abrechnen“ ab. Haben rechnet{" "}
          Minijobs mit Pauschsteuer{gesellschaft && " und Gesellschafter-Geschäftsführer ohne Sozialversicherungspflicht"}. Lass sozialversicherungspflichtig
          Beschäftigte extern abrechnen.
        </p>
      ) : (
        <table className="report-table stack-table">
          <thead>
            <tr>
              <th scope="col">Nr.</th>
              <th scope="col">Name</th>
              <th scope="col">Beschäftigung</th>
              <th scope="col" className="num">
                Monatsgehalt
              </th>
              <th scope="col">Zeitraum</th>
              <th scope="col">Lohnkonto {jahr}</th>
            </tr>
          </thead>
          <tbody>
            {data.employees.map((e) => (
              <tr key={e.id}>
                <td data-label="Nr.">{e.personalnummer}</td>
                <th scope="row" data-label="Name">
                  <Link to="/lohn/mitarbeiter/$id" params={{ id: e.id }}>
                    {e.name}
                  </Link>
                </th>
                <td data-label="Beschäftigung">{BESCHAEFTIGUNGSARTEN[e.art]}</td>
                <td className="num" data-label="Monatsgehalt">
                  {formatEuro(e.monatsgehalt)}
                </td>
                <td data-label="Zeitraum">{e.austritt ? `${formatDate(e.eintritt)} – ${formatDate(e.austritt)}` : `seit ${formatDate(e.eintritt)}`}</td>
                <td data-label={`Lohnkonto ${jahr}`}>
                  <a href={`/api/lohn/lohnkonto/${e.id}/${jahr}/pdf`} aria-label={`Lohnkonto ${jahr} von ${e.name} als PDF`}>
                    PDF
                  </a>{" "}
                  ·{" "}
                  <a href={`/api/lohn/lohnkonto/${e.id}/${jahr}/csv`} aria-label={`Lohnkonto ${jahr} von ${e.name} als CSV`}>
                    CSV
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function LohnPage() {
  const data = Route.useLoaderData();
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/lohn")}</div>
          <h1>Lohn {data.monat.name}</h1>
        </div>
        <MonatWahl data={data} />
      </div>
      <div className="stack" style={{ gap: 24 }}>
        <p className="muted small" style={{ margin: 0, maxWidth: 760 }}>
          Haben rechnet Lohnsteuer, Solidaritätszuschlag, Kirchensteuer und Sozialversicherung, hält die Abrechnung fest, bucht sie und gibt Entgeltabrechnung
          und Lohnkonto aus. Die <Link to="/lohn/anmeldung">Lohnsteuer-Anmeldung</Link> geht über ELSTER ans Finanzamt. Die Zahlungen ordnest du im{" "}
          <Link to="/bank">Bankabgleich</Link> zu (Lohn/Gehalt, Lohnsteuer, SV-Beiträge). Meldungen an die Sozialversicherung übermittelt Haben nicht.
        </p>
        <Abrechnen data={data} />
        {data.monat.zeilen.map((z) => (
          <MitarbeiterMonat key={z.employee.id} zeile={z} />
        ))}
        <LohnZahlungen key={`${data.monat.year}-${data.monat.month}`} name={data.monat.name} data={data.zahlungen} />
        <MitarbeiterListe data={data} />
      </div>
    </>
  );
}
