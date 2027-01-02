import { tabTitel } from "../../../lib/tab-titel.ts";
import { formatCurrency, inCentRange } from "@haben/core";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { z } from "zod/mini";
import { FilterLeiste, FilterSuche, useTextInAdresse, zaehlerHoechstens, zaehlerText } from "../../../components/ListenFilter.tsx";
import { KeineTreffer, StandChips } from "../../../components/VerkaufslistenFilter.tsx";
import { ZeitraumPicker } from "../../../components/ZeitraumPicker.tsx";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { EntwurfLoeschenDialog, useEntwurfLoeschen } from "../../../components/ZeilenAktionen.tsx";
import { useAction } from "../../../lib/use-action.ts";
import { useTextTreffer } from "../../../lib/use-text-treffer.ts";
import { parseSuchbetrag, suchbetragPasst } from "../../../lib/suchbetrag.ts";
import { copyQuoteFn, getQuoteTextHits, getQuotes, removeQuoteDraft } from "../../../server/functions/quotes.ts";
import aktionenStyles from "../../../styles/zeilen-aktionen.css?url";
import { menueGruppe } from "../../../lib/menue-gruppe.ts";
import { ANGEBOTSFILTER, ANGEBOTSFILTER_NAME, filterAngebote, verkaufslisteAdresse } from "../../../lib/verkaufslisten.ts";
import { AngeboteTabelle } from "./-angebote-tabelle.tsx";

/** Einzahl, Mehrzahl und Dativ für den Zähler */
const ANGEBOTE = ["Angebot", "Angebote", "Angeboten"] as const;

export const Route = createFileRoute("/_app/angebote/")({
  validateSearch: z.object({ ...verkaufslisteAdresse, status: z.optional(z.enum(ANGEBOTSFILTER)) }),
  loader: () => getQuotes(),
  head: () => ({ meta: [{ title: tabTitel("Angebote") }], links: [{ rel: "stylesheet", href: aktionenStyles }] }),
  component: QuotesPage,
});

const ladeTextTreffer = (suche: string) => getQuoteTextHits({ data: { suche } });

function QuotesPage() {
  const quotes = Route.useLoaderData();
  const { suche, status, von, bis } = Route.useSearch();
  const navigate = Route.useNavigate();
  const [query, setQuery] = useTextInAdresse(suche, (suche) => void navigate({ search: (prev) => ({ ...prev, suche }), replace: true, resetScroll: false }));
  const copyQuote = useServerFn(copyQuoteFn);
  const deleteQuote = useServerFn(removeQuoteDraft);
  const { busy, notice, run } = useAction();
  const onDuplicate = (id: string) =>
    void run(async () => {
      const draft = await copyQuote({ data: id });
      await navigate({ to: "/angebote/$id", params: { id: draft.id } });
    });
  const loeschen = useEntwurfLoeschen((id) => deleteQuote({ data: id }), run);
  const needle = query.trim().toLowerCase();
  const range = parseSuchbetrag(query);
  // Positionen, Einleitung und Hinweis durchsucht der Server (#2075)
  const nachText = useTextTreffer(query, ladeTextTreffer, quotes);
  const gesucht = needle
    ? quotes.filter(
        (quote) =>
          nachText.has(quote.id) ||
          (range !== null && (quote.imported ? quote.currency === "EUR" && inCentRange(range, quote.gross) : suchbetragPasst(range, quote))) ||
          [quote.number, quote.customer, quote.imported ? null : quote.contactName].some((v) => v?.toLowerCase().includes(needle)),
      )
    : quotes;
  const shown = filterAngebote(gesucht, { status, von, bis });
  const offen = quotes.flatMap((q) => (!q.imported && q.listStatus === "offen" ? [q] : []));
  // Je Währung eine Summe, ohne Umrechnung: Ein Angebot in CHF zählt nicht in die Euro-Summe (#2063)
  const offenSummen = [...new Set(offen.map((q) => q.currency))].sort().map((currency) =>
    formatCurrency(
      offen.filter((q) => q.currency === currency).reduce((summe, q) => summe + q.net, 0),
      currency,
    ),
  );
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/angebote")}</div>
          <h1>Angebote</h1>
        </div>
        <div className="actions">
          <Link to="/angebote/neu" className="btn btn-primary">
            Neues Angebot
          </Link>
        </div>
      </div>
      <p className="muted small" style={{ margin: 0, maxWidth: 760 }}>
        Angebote schreibst du vor der Rechnung; nimmt der Kunde an, wird daraus mit einem Klick eine Rechnung.
      </p>
      {offen.length > 0 && (
        <p className="muted" style={{ marginTop: 0 }}>
          {offen.length} {offen.length === 1 ? "Angebot wartet" : "Angebote warten"} auf Antwort, zusammen {offenSummen.join(" und ")} netto.
        </p>
      )}
      {quotes.length > 0 && (
        <FilterLeiste
          label="Angebote filtern"
          zaehler={zaehlerText(shown.length, quotes.length, ANGEBOTE)}
          hoechstens={zaehlerHoechstens(quotes.length, ANGEBOTE)}
        >
          <FilterSuche label="Angebote durchsuchen" placeholder="Suchen: Nummer, Kunde oder Text" value={query} onChange={setQuery} />
          <ZeitraumPicker
            zeitraum={{ von, bis }}
            onChange={(z) => void navigate({ search: (prev) => ({ ...prev, von: z.von, bis: z.bis }), resetScroll: false })}
          />
          <StandChips liste="/angebote" namen={ANGEBOTSFILTER_NAME} />
        </FilterLeiste>
      )}
      <NoticeBanner notice={notice} />
      <section className="card" aria-label="Angebotsliste">
        {quotes.length === 0 ? (
          <>
            <p className="muted" style={{ margin: 0 }}>
              Hier stehen die Angebote, die du an Kunden schreibst.
            </p>
            <Link to="/angebote/neu" className="btn btn-primary" style={{ alignSelf: "flex-start" }}>
              Neues Angebot
            </Link>
          </>
        ) : shown.length === 0 ? (
          <KeineTreffer
            liste="/angebote"
            keine="Kein Angebot"
            query={query}
            stand={status && ANGEBOTSFILTER_NAME[status]}
            zeitraum={{ von, bis }}
            onReset={() => setQuery("")}
          />
        ) : (
          <AngeboteTabelle angebote={shown} busy={busy} onKopieren={onDuplicate} onLoeschen={({ id, customer }) => loeschen.fragen({ id, kunde: customer })} />
        )}
      </section>
      <EntwurfLoeschenDialog loeschen={loeschen}>
        Der Entwurf{loeschen.entwurf?.kunde ? ` für ${loeschen.entwurf.kunde}` : ""} wird endgültig entfernt. Das lässt sich nicht rückgängig machen.
      </EntwurfLoeschenDialog>
    </>
  );
}
