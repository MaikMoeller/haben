import { tabTitel } from "../../../lib/tab-titel.ts";
import { currentMonth, periodLabel, previousPeriod, type VatPeriod } from "@haben/core";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { z } from "zod/mini";
import { herkunftOptionen, JOURNAL_SOURCE, type JournalSource } from "../../../components/Ledger.tsx";
import { JahrAuswahl, MonatAuswahl, Zeitraumwahl } from "../../../components/Zeitraumwahl.tsx";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { useAction } from "../../../lib/use-action.ts";
import { getJournal } from "../../../server/functions/journal.ts";
import styles from "../../../styles/auswertungen.css?url";
import { ERSTES_JAHR, LETZTES_JAHR, naheJahre } from "../../../lib/jahre.ts";
import { Field } from "../../../components/Field.tsx";
import { FilterLeiste, FilterSuche, textfilterWechsel, textInAdresse, useTextInAdresse, zaehlerText } from "../../../components/ListenFilter.tsx";
import { menueGruppe } from "../../../lib/menue-gruppe.ts";
import { journalPasst } from "./-journal-filter.ts";
import { type Entry, JournalTabelle } from "./-journal-tabelle.tsx";

/** Konten haben vier bis acht Ziffern; das Feld nimmt nicht mehr an als die Adresse, sonst zeigte sie die Fehlerseite */
const KONTO_STELLEN = 8;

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

type JournalFilterStand = ReturnType<typeof useJournalFilter>;

/** Herkunft, Konto und Suchtext aus der Adresse; Konto und Text schreibt das Feld nach einer Pause hinein */
function useJournalFilter(entries: Entry[]) {
  const { herkunft, konto, suche } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const setzeText = (feld: "suche" | "konto", wert: string | undefined) =>
    void navigate({ search: (s) => ({ ...s, [feld]: wert }), replace: true, resetScroll: false, state: textfilterWechsel });
  const [query, setQuery] = useTextInAdresse(suche, (wert) => setzeText("suche", wert));
  const [account, setAccount] = useTextInAdresse(konto, (wert) => setzeText("konto", wert), "konto");
  const setHerkunft = (wert: JournalSource | undefined) => void navigate({ search: (s) => ({ ...s, herkunft: wert }) });
  const gefiltert = useMemo(() => {
    const acc = account.trim();
    return entries.filter(
      (e) =>
        (!herkunft || e.sourceType === herkunft) &&
        (!acc || e.lines.some((l) => l.account.startsWith(acc))) &&
        journalPasst(
          e.description,
          e.lines.map((l) => l.name),
          query,
        ),
    );
  }, [entries, herkunft, account, query]);
  const counts: Record<string, number> = {};
  for (const e of entries) counts[e.sourceType] = (counts[e.sourceType] ?? 0) + 1;
  const zuruecksetzen = () => {
    setQuery("");
    setAccount("");
  };
  return { query, setQuery, account, setAccount, herkunft, setHerkunft, counts, gefiltert, zuruecksetzen };
}

/** Suche, Herkunft (Auswahl: bis zu 15 Werte, nur die des Monats) und Kontonummer, rechts die Zahl der Buchungen */
function JournalFilter({ filter, gesamt }: { filter: JournalFilterStand; gesamt: number }) {
  const { query, setQuery, account, setAccount, herkunft, setHerkunft, counts, gefiltert } = filter;
  return (
    <FilterLeiste label="Buchungen filtern" zaehler={zaehlerText(gefiltert.length, gesamt, ["Buchung", "Buchungen"])}>
      <FilterSuche label="Buchungen durchsuchen" placeholder="Suchen: Text oder Kontoname" value={query} onChange={setQuery} />
      <Field label="Herkunft" hideLabel>
        {(control) => (
          <select {...control} value={herkunft ?? ""} onChange={(e) => setHerkunft((e.target.value || undefined) as JournalSource | undefined)}>
            <option value="">Alle Herkünfte</option>
            {herkunftOptionen(counts, herkunft).map((s) => (
              <option key={s} value={s}>
                {`${JOURNAL_SOURCE[s]} · ${counts[s] ?? 0}`}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Kontonummer" hideLabel className="filter-konto">
        {(control) => (
          <input
            {...control}
            value={account}
            onChange={(e) => setAccount(e.target.value.replace(/\D/g, "").slice(0, KONTO_STELLEN))}
            maxLength={KONTO_STELLEN}
            inputMode="numeric"
            placeholder="Kontonummer"
          />
        )}
      </Field>
    </FilterLeiste>
  );
}
