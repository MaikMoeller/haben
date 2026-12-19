import { tabTitel } from "../../../../lib/tab-titel.ts";
import { Link, createFileRoute, notFound, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { currentYear, isKapitalgesellschaft } from "@haben/core";
import { formatDate } from "../../../../lib/format.ts";
import { LohnVermerke } from "../../../../components/LohnVermerke.tsx";
import { beschaeftigungsartenFor, MitarbeiterForm } from "../../../../components/MitarbeiterForm.tsx";
import { NoticeBanner } from "../../../../components/NoticeBanner.tsx";
import { useAction } from "../../../../lib/use-action.ts";
import { getMitarbeiter, saveMitarbeiterFn } from "../../../../server/functions/lohn.ts";

export const Route = createFileRoute("/_app/lohn/mitarbeiter/$id")({
  loader: async ({ params }) => {
    const mitarbeiter = await getMitarbeiter({ data: params.id });
    if (!mitarbeiter) throw notFound();
    return mitarbeiter;
  },
  head: ({ loaderData }) => ({ meta: [{ title: tabTitel(loaderData ? `${loaderData.vorname} ${loaderData.nachname}` : "Mitarbeiter") }] }),
  component: MitarbeiterPage,
});

function MitarbeiterPage() {
  const m = Route.useLoaderData();
  const router = useRouter();
  const save = useServerFn(saveMitarbeiterFn);
  const { busy, notice, run } = useAction();
  const gesellschaft = isKapitalgesellschaft(Route.useRouteContext().rechtsform);
  const jahr = currentYear();
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/lohn">Lohn</Link> › Personalnummer {m.personalnummer}
          </div>
          <h1>
            {m.vorname} {m.nachname}
          </h1>
        </div>
        <div className="actions">
          <a className="btn" href={`/api/lohn/lohnkonto/${m.id}/${jahr}/pdf`}>
            Lohnkonto {jahr} (PDF)
          </a>
          <a className="btn" href={`/api/lohn/lohnkonto/${m.id}/${jahr}/csv`}>
            Lohnkonto {jahr} (CSV)
          </a>
        </div>
      </div>
      <div className="stack">
        {m.art === "beschaeftigt" ? (
          <section className="card stack">
            <h2>Sozialversicherungspflichtige Beschäftigung</h2>
            <p>Bitte extern abrechnen lassen. Bisherige Abrechnungen und Entwürfe kannst du unter Lohn im jeweiligen Monat ansehen.</p>
            <p>
              Eintritt {formatDate(m.eintritt)}
              {m.austritt && ` · Austritt ${formatDate(m.austritt)}`}
              {m.krankenkasse && ` · ${m.krankenkasse}`}
            </p>
          </section>
        ) : (
          <>
            <p className="muted small" style={{ margin: 0 }}>
              Änderungen gelten für neue Abrechnungen. Festgeschriebene Abrechnungen behalten den Stand, mit dem sie gerechnet sind; Entwürfe rechnest du nach
              einer Änderung neu.
            </p>
            <MitarbeiterForm
              initial={m}
              arten={beschaeftigungsartenFor(gesellschaft, m.art)}
              submitLabel="Speichern"
              busy={busy}
              onSubmit={(werte) =>
                void run(async () => {
                  await save({ data: { id: m.id, data: werte } });
                  await router.invalidate();
                }, "Stammdaten gespeichert.")
              }
            />
            <NoticeBanner notice={notice} />
          </>
        )}
        <LohnVermerke id={m.id} vermerke={m.lohnVermerke} />
      </div>
    </>
  );
}
