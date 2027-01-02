import { tabTitel } from "../../../lib/tab-titel.ts";
import { Link, createFileRoute } from "@tanstack/react-router";
import { z } from "zod/mini";
import { FilterLeiste, FilterSuche, useTextInAdresse, zaehlerHoechstens, zaehlerText } from "../../../components/ListenFilter.tsx";
import { BESTAETIGUNGSFILTER, BESTAETIGUNGSFILTER_NAME, bestaetigungsChips, verkaufslisteAdresse } from "../../../lib/verkaufslisten.ts";
import { KeineTreffer, Seitenwahl, StandChips } from "../../../components/VerkaufslistenFilter.tsx";
import { ZeitraumPicker } from "../../../components/ZeitraumPicker.tsx";
import { useBereichAktiv } from "../../../lib/use-bereich.ts";
import { menueGruppe } from "../../../lib/menue-gruppe.ts";
import { getOrderConfirmations } from "../../../server/functions/order-confirmations.ts";
import { ConfirmationTable } from "./-bestaetigung-tabelle.tsx";
import aktionenStyles from "../../../styles/zeilen-aktionen.css?url";

/** Einzahl, Mehrzahl und Dativ für den Zähler */
const BESTAETIGUNGEN = ["Auftragsbestätigung", "Auftragsbestätigungen", "Auftragsbestätigungen"] as const;

export const Route = createFileRoute("/_app/auftragsbestaetigungen/")({
  validateSearch: z.object({
    ...verkaufslisteAdresse,
    status: z.optional(z.enum(BESTAETIGUNGSFILTER)),
    seite: z.optional(z.int().check(z.minimum(1), z.maximum(10_000_000))),
  }),
  loaderDeps: ({ search }) => ({ ...search, suche: search.suche?.trim().slice(0, 100) || undefined }),
  loader: ({ deps }) => getOrderConfirmations({ data: { search: deps.suche, page: deps.seite, status: deps.status, von: deps.von, bis: deps.bis } }),
  head: () => ({ meta: [{ title: tabTitel("Auftragsbestätigungen") }], links: [{ rel: "stylesheet", href: aktionenStyles }] }),
  component: OrderConfirmationsPage,
});

function OrderConfirmationsPage() {
  const { data, total, alle, limit, offset } = Route.useLoaderData();
  const { suche, status, von, bis } = Route.useSearch();
  const navigate = Route.useNavigate();
  const lieferscheine = useBereichAktiv("/lieferscheine");
  const schreiben = useBereichAktiv("rechnungserstellung");
  const chips = bestaetigungsChips({ lieferscheine, schreiben }, status);
  // Gesucht wird mit dem gekürzten Text, nicht mit dem rohen aus der Adresse
  const { suche: gesucht } = Route.useLoaderDeps();
  // Gesucht wird auf dem Server; die Adresse bekommt den Text nach einer kurzen Pause, eine neue Suche beginnt auf Seite 1
  const [query, setQuery] = useTextInAdresse(
    suche,
    (suche) => void navigate({ search: (prev) => ({ ...prev, suche, seite: undefined }), replace: true, resetScroll: false }),
    "suche",
    100,
  );
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/auftragsbestaetigungen")}</div>
          <h1>Auftragsbestätigungen</h1>
        </div>
        <div className="actions">
          <Link to="/auftragsbestaetigungen/neu" className="btn btn-primary">
            Neue Auftragsbestätigung
          </Link>
        </div>
      </div>
      {alle > 0 && (
        <FilterLeiste
          label="Auftragsbestätigungen filtern"
          zaehler={zaehlerText(total, alle, BESTAETIGUNGEN)}
          hoechstens={zaehlerHoechstens(alle, BESTAETIGUNGEN)}
        >
          <FilterSuche
            label="Auftragsbestätigungen durchsuchen"
            placeholder="Suchen: Nummer, Kunde oder Referenz"
            value={query}
            maxLength={100}
            onChange={setQuery}
          />
          <ZeitraumPicker
            zeitraum={{ von, bis }}
            onChange={(z) => void navigate({ search: (prev) => ({ ...prev, von: z.von, bis: z.bis, seite: undefined }), resetScroll: false })}
          />
          {Object.keys(chips).length > 0 && <StandChips liste="/auftragsbestaetigungen" namen={chips} />}
        </FilterLeiste>
      )}
      <section className="card" aria-label="Liste der Auftragsbestätigungen">
        {alle === 0 ? (
          <>
            <p className="muted" style={{ margin: 0 }}>
              Hier stehen die Auftragsbestätigungen, die du an Kunden schreibst, direkt oder zu einem angenommenen Angebot.
            </p>
            <Link to="/auftragsbestaetigungen/neu" className="btn btn-primary" style={{ alignSelf: "flex-start" }}>
              Neue Auftragsbestätigung
            </Link>
          </>
        ) : total === 0 ? (
          <KeineTreffer
            liste="/auftragsbestaetigungen"
            keine="Keine Auftragsbestätigung"
            query={gesucht}
            stand={status && BESTAETIGUNGSFILTER_NAME[status]}
            zeitraum={{ von, bis }}
            onReset={() => setQuery("")}
          />
        ) : (
          <ConfirmationTable rows={data} />
        )}
        <Seitenwahl liste="/auftragsbestaetigungen" label="Seiten der Auftragsbestätigungen" stand={{ total, limit, offset }} />
      </section>
    </>
  );
}
