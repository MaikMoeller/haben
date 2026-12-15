import { currentYear, ASSET_KINDS, ASSET_METHODS, formatEuro, gewinnermittlungImJahr, nutztHandelsplan, isKapitalgesellschaft } from "@haben/core";
import { Link, createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { z } from "zod/mini";
import { Icon } from "../../../components/Icon.tsx";
import { formatDate } from "../../../lib/format.ts";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { useAction } from "../../../lib/use-action.ts";
import { bookDepreciationFn, getAssets, getIabFn } from "../../../server/functions/assets.ts";
import { ConfirmDialog } from "../../../components/ConfirmDialog.tsx";
import { Status } from "../../../components/Status.tsx";
import { menueGruppe } from "../../../lib/menue-gruppe.ts";
import { JahrAuswahl, Zeitraumwahl } from "../../../components/Zeitraumwahl.tsx";
import { ERSTES_JAHR, LETZTES_JAHR, jahrSchritt } from "../../../lib/jahre.ts";
import styles from "../../../styles/auswertungen.css?url";

import { GeleasteFahrzeuge } from "./-fahrzeuge.tsx";
import { IabAnlagen } from "./-iab.tsx";
import { offenGrund, privatnutzungText, sichtbareAnlagen } from "./-liste.ts";

export const Route = createFileRoute("/_app/anlagen/")({
  validateSearch: z.object({ jahr: z.optional(z.int().check(z.minimum(ERSTES_JAHR), z.maximum(LETZTES_JAHR))) }),
  loaderDeps: ({ search }) => ({ year: search.jahr ?? currentYear() }),
  loader: async ({ deps }) => {
    const [anlagen, iab] = await Promise.all([getAssets({ data: deps.year }), getIabFn()]);
    return { ...anlagen, iab };
  },
  head: () => ({ meta: [{ title: "Anlagen · Haben" }], links: [{ rel: "stylesheet", href: styles }] }),
  component: AssetsPage,
});

function AssetsPage() {
  const data = Route.useLoaderData();
  const router = useRouter();
  const navigate = useNavigate();
  const book = useServerFn(bookDepreciationFn);
  const [confirming, setConfirming] = useState(false);
  const { busy, notice, setNotice, run } = useAction();
  const { year, assets, vehicles } = data;
  // Was das Buchen des Jahres bucht: Anlagen und gemietete oder geleaste Fahrzeuge (#3085)
  const offeneFahrzeuge = vehicles.filter((v) => v.pending);
  const offen = data.pending + offeneFahrzeuge.length;
  // Der Name sagt, was gebucht wird (DESIGN.md › Rückfragen)
  const buchenWas = data.pending > 0 ? (offeneFahrzeuge.length > 0 ? "AfA und Privatnutzung" : "AfA") : "Privatnutzung";
  const buchenTitel = `${buchenWas} ${year} buchen`;
  // Privatnutzung und EÜR gibt es nur im Einzelunternehmen; in GmbH und UG ist die Privatnutzung Arbeitslohn
  const { rechtsform, bilanzAbJahr, bilanzEinstieg } = Route.useRouteContext();
  const person = !isKapitalgesellschaft(rechtsform);
  const euer = gewinnermittlungImJahr({ rechtsform, bilanzAbJahr, bilanzEinstieg }, year) === "euer";
  const handelsplan = nutztHandelsplan(rechtsform);

  const zurueck = jahrSchritt(year, -1);
  const vor = jahrSchritt(year, 1);
  // Jahre, in denen es Anlagen gibt, und das aktuelle
  const years = [...new Set([currentYear(), year, ...assets.flatMap((a) => a.schedule.map((r) => r.year)).filter((y) => y <= currentYear() + 1)])].sort(
    (a, b) => b - a,
  );
  const shown = sichtbareAnlagen(assets, year);
  const total = (pick: (a: (typeof assets)[number]) => number) => shown.reduce((s, a) => s + pick(a), 0);

  const bookNow = () => {
    void run(async () => {
      const result = await book({ data: year });
      await router.invalidate();
      const teile = [
        result.booked > 0 && `AfA ${year} für ${result.booked} ${result.booked === 1 ? "Anlage" : "Anlagen"}`,
        result.vehicles > 0 && `Privatnutzung ${year} für ${result.vehicles} ${result.vehicles === 1 ? "Fahrzeug" : "Fahrzeuge"}`,
      ].filter(Boolean);
      setNotice({ tone: "ok", text: `${teile.join(" und ")} gebucht.` });
    });
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/anlagen")}</div>
          <h1>Anlagen {year}</h1>
        </div>
        <div className="actions">
          <Zeitraumwahl
            label="Jahr wählen"
            zurueck={zurueck ? { label: zurueck.label, link: { to: "/anlagen", search: { jahr: zurueck.jahr } } } : null}
            vor={vor ? { label: vor.label, link: { to: "/anlagen", search: { jahr: vor.jahr } } } : null}
          >
            <JahrAuswahl jahr={year} jahre={years} onWahl={(jahr) => void navigate({ to: "/anlagen", search: { jahr } })} />
          </Zeitraumwahl>
          <Link to="/csv-import" search={{ art: "anlagen" }} className="btn">
            CSV importieren
          </Link>
          <Link to="/anlagen/neu" className="btn">
            Anlage übernehmen
          </Link>
          {/* Ohne offene Abschreibung kein Knopf, der nur gesperrt herumsteht */}
          {offen > 0 && (
            <button type="button" className="btn btn-primary" onClick={() => setConfirming(true)} disabled={busy || !data.canBook}>
              {buchenTitel}
            </button>
          )}
        </div>
      </div>
      <p className="muted small" style={{ margin: 0, maxWidth: 760 }}>
        Das Anlagenverzeichnis führt die Anschaffungen, die du über mehrere Jahre abschreibst.
      </p>

      <ConfirmDialog open={confirming} title={`${buchenTitel}?`} confirmLabel={`${buchenWas} buchen`} onConfirm={bookNow} onClose={() => setConfirming(false)}>
        {data.pending > 0 && (
          <p>
            Die Abschreibungen {person && "und die Privatnutzung "}für {year} werden für {data.pending} {data.pending === 1 ? "Anlage" : "Anlagen"} gebucht und
            festgeschrieben; danach lassen sich Anschaffungskosten, Nutzungsdauer und Abgang in {year} nicht mehr ändern.
          </p>
        )}
        {offeneFahrzeuge.length > 0 && (
          <p>
            Die Privatnutzung {year} von {offeneFahrzeuge.map((v) => `„${v.name}“`).join(", ")} wird je Monat gebucht und festgeschrieben; danach lassen sich
            Listenpreis, Antrieb, Satz, Umsatzsteuer, Beginn und „In Haben ab“ nicht mehr ändern.
          </p>
        )}
      </ConfirmDialog>
      {!data.canBook && offen > 0 && (
        <div className="banner banner-info" role="status">
          <Icon name="info" />
          <span>
            „{buchenTitel}“ geht ab dem 1. Dezember.
            {euer && " In der EÜR ist das schon enthalten."}
          </span>
        </div>
      )}
      <NoticeBanner notice={notice} />

      <IabAnlagen daten={data.iab} anlagen={assets} jahr={year} kapitalgesellschaft={handelsplan} />

      <section className="card" aria-label="Anlagen">
        {shown.length === 0 ? (
          <>
            <p className="muted" style={{ margin: 0 }}>
              Keine Anlagen in {year}; neue entstehen beim Buchen eines Belegs mit der Kategorie „Anlagegut“.
            </p>
            <Link to="/anlagen/neu" className="btn" style={{ alignSelf: "flex-start" }}>
              Anlage übernehmen
            </Link>
          </>
        ) : (
          <div className="table asset-liste">
            <div className="table-row head asset-cols">
              <div>Anlage</div>
              <div>Anschaffung</div>
              <div className="num">Buchwert 1.1.</div>
              <div className="num">Zugang</div>
              <div className="num">{handelsplan ? "AfA" : "AfA inkl. Sonder-AfA"}</div>
              <div className="num">Abgang</div>
              <div className="num">Buchwert 31.12.</div>
              <div>Status</div>
            </div>
            {shown.map((asset) => (
              <Link key={asset.id} to="/anlagen/$id" params={{ id: asset.id }} className="table-row asset-cols">
                <div>
                  {asset.name}
                  <div className="small muted">
                    {ASSET_KINDS[asset.kind].label} · {ASSET_METHODS[asset.method]}
                    {privatnutzungText(asset)}
                  </div>
                </div>
                <div className="small">
                  {formatDate(asset.acquisitionDate)}
                  <div className="muted">{formatEuro(asset.cost)}</div>
                </div>
                <div className="num">{formatEuro(asset.year?.opening ?? asset.closing ?? 0)}</div>
                <div className="num">{formatEuro(asset.year?.addition ?? 0)}</div>
                <div className="num">{formatEuro((asset.year?.depreciation ?? 0) + (asset.year?.specialDepreciation ?? 0))}</div>
                <div className="num">{formatEuro(asset.year?.disposal ?? 0)}</div>
                <div className="num">{formatEuro(asset.year?.closing ?? asset.closing ?? 0)}</div>
                <div>
                  {asset.bookedYears.includes(year) ? (
                    <Status tone="ok">Gebucht</Status>
                  ) : offenGrund(asset) ? (
                    <Status detail={offenGrund(asset)!}>Offen</Status>
                  ) : null}
                </div>
              </Link>
            ))}
            <div className="table-row asset-cols" style={{ fontWeight: 600 }}>
              <div>Summe</div>
              <div />
              <div className="num">{formatEuro(total((a) => a.year?.opening ?? a.closing ?? 0))}</div>
              <div className="num">{formatEuro(total((a) => a.year?.addition ?? 0))}</div>
              <div className="num">{formatEuro(total((a) => (a.year?.depreciation ?? 0) + (a.year?.specialDepreciation ?? 0)))}</div>
              <div className="num">{formatEuro(total((a) => a.year?.disposal ?? 0))}</div>
              <div className="num">{formatEuro(total((a) => a.year?.closing ?? a.closing ?? 0))}</div>
              <div />
            </div>
          </div>
        )}
      </section>

      {(person || vehicles.length > 0) && <GeleasteFahrzeuge fahrzeuge={vehicles} jahr={year} />}
    </>
  );
}
