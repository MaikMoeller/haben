import { tabTitel } from "../../../lib/tab-titel.ts";
import { currentMonth, periodLabel, previousPeriod, type VatPeriod } from "@haben/core";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { z } from "zod/mini";
import { JOURNAL_SOURCE, type JournalSource } from "../../../lib/journal-herkunft.ts";
import { JahrAuswahl, MonatAuswahl, Zeitraumwahl } from "../../../components/Zeitraumwahl.tsx";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { useAction } from "../../../lib/use-action.ts";
import { getJournal } from "../../../server/functions/journal.ts";
import styles from "../../../styles/auswertungen.css?url";
import { ERSTES_JAHR, LETZTES_JAHR, naheJahre } from "../../../lib/jahre.ts";
import { textInAdresse } from "../../../lib/text-in-adresse.ts";
import { menueGruppe } from "../../../lib/menue-gruppe.ts";
import { KONTO_STELLEN } from "./-journal-filter.ts";
import { JournalFilter, useJournalFilter } from "./-journal-filterleiste.tsx";
import { JournalTabelle } from "./-journal-tabelle.tsx";

export const Route = createFileRoute("/_app/buchungen/")({
  validateSearch: z.object({
    jahr: z.optional(z.int()),
    monat: z.optional(z.int().check(z.minimum(1), z.maximum(12))),
    /** Filter über der Liste (DESIGN.md › Filter über Listen); sie laden nichts neu */
    herkunft: z.optional(z.enum(Object.keys(JOURNAL_SOURCE) as [JournalSource, ...JournalSource[]])),
    konto: z.optional(textInAdresse(z.string().check(z.regex(new RegExp(`^\\d{1,${KONTO_STELLEN}}$`))))),
    // Ohne Längengrenze wie in Bank und Belegen: Das Suchfeld nimmt jeden Text, gefiltert wird nur im Browser
    suche: z.optional(textInAdresse(z.string())),
  }),
  loaderDeps: ({ search }) => ({ jahr: search.jahr, monat: search.monat }),
  loader: ({ deps }) => {
    const now = currentMonth();
    const period = { year: deps.jahr ?? now.year, month: deps.monat ?? now.month };
    return getJournal({ data: period }).then((entries) => ({ period, entries }));
  },
  head: () => ({ meta: [{ title: tabTitel("Buchungen") }], links: [{ rel: "stylesheet", href: styles }] }),
  component: JournalPage,
});

function nextPeriod({ year, month }: VatPeriod): VatPeriod {
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
}

/** Leerer Monat: der Satz und, wie im Seitenkopf, nur für den Inhaber der Knopf zum Erfassen */
function JournalLeer({ inhaber }: { inhaber: boolean }) {
  return (
    <>
      <p className="muted" style={{ margin: 0 }}>
        Hier stehen die festgeschriebenen Buchungen des Monats.
      </p>
      {inhaber && (
        <Link to="/buchungen/neu" className="btn btn-primary" style={{ alignSelf: "flex-start" }}>
          Buchung erfassen
        </Link>
      )}
    </>
  );
}

function JournalPage() {
  const { period, entries } = Route.useLoaderData();
  const { user } = Route.useRouteContext();
  const inhaber = user.role === "inhaber";
  const { notice, ...aktion } = useAction();
  const filter = useJournalFilter(entries);
  const prev = previousPeriod(period);
  const next = nextPeriod(period);
  const navigate = useNavigate({ from: Route.fullPath });
  // Die Filter bleiben beim Blättern stehen (DESIGN.md › Filter über Listen)
  const suche = Route.useSearch();
  const gehe = (jahr: number, monat: number) => void navigate({ search: { ...suche, jahr, monat } });
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/buchungen", inhaber)}</div>
          <h1>Buchungen {periodLabel(period)}</h1>
        </div>
        <div className="actions">
          <Zeitraumwahl
            label="Monat wählen"
            zurueck={
              prev.year >= ERSTES_JAHR
                ? { label: `Vormonat ${periodLabel(prev)}`, link: { to: "/buchungen", search: { ...suche, jahr: prev.year, monat: prev.month } } }
                : null
            }
            vor={
              next.year <= LETZTES_JAHR
                ? { label: `Folgemonat ${periodLabel(next)}`, link: { to: "/buchungen", search: { ...suche, jahr: next.year, monat: next.month } } }
                : null
            }
          >
            <MonatAuswahl monat={period.month} onWahl={(monat) => gehe(period.year, monat)} />
            <JahrAuswahl jahr={period.year} jahre={naheJahre(period.year)} onWahl={(jahr) => gehe(jahr, period.month)} />
          </Zeitraumwahl>
          {inhaber && (
            <Link to="/buchungen/neu" className="btn btn-primary">
              Buchung erfassen
            </Link>
          )}
        </div>
      </div>
      <p className="muted small" style={{ margin: 0, maxWidth: 760 }}>
        Das Journal: alle festgeschriebenen Buchungen des Monats.
      </p>
      <NoticeBanner notice={notice} />
      {entries.length > 0 && <JournalFilter filter={filter} gesamt={entries.length} />}
      <section className="card" aria-label="Buchungen">
        {entries.length === 0 ? (
          <JournalLeer inhaber={inhaber} />
        ) : (
          <JournalTabelle entries={filter.gefiltert} period={period} rolle={user.role} aktion={aktion} zuruecksetzen={filter.zuruecksetzen} />
        )}
      </section>
    </>
  );
}
