import { tabTitel } from "../../../lib/tab-titel.ts";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { z } from "zod/mini";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { FilterLeiste, FilterSuche, useTextInAdresse, zaehlerHoechstens, zaehlerText } from "../../../components/ListenFilter.tsx";
import { LIEFERSCHEINFILTER, LIEFERSCHEINFILTER_NAME, verkaufslisteAdresse } from "../../../lib/verkaufslisten.ts";
import { KeineTreffer, Seitenwahl, StandChips } from "../../../components/VerkaufslistenFilter.tsx";
import { ZeitraumPicker } from "../../../components/ZeitraumPicker.tsx";
import { LieferscheineTabelle } from "./-lieferscheine-tabelle.tsx";
import { EntwurfLoeschenDialog, useEntwurfLoeschen } from "../../../components/ZeilenAktionen.tsx";
import { LieferscheineAbrechnenKnopf } from "../../../components/LieferscheineAbrechnen.tsx";
import { menueGruppe } from "../../../lib/menue-gruppe.ts";
import { useAction } from "../../../lib/use-action.ts";
import { getDeliveryNoteList, newFreeDeliveryNote, removeDeliveryNote } from "../../../server/functions/delivery-notes.ts";
import aktionenStyles from "../../../styles/zeilen-aktionen.css?url";

/** Einzahl, Mehrzahl und Dativ für den Zähler */
const LIEFERSCHEINE = ["Lieferschein", "Lieferscheine", "Lieferscheinen"] as const;

export const Route = createFileRoute("/_app/lieferscheine/")({
  validateSearch: z.object({
    ...verkaufslisteAdresse,
    status: z.optional(z.enum(LIEFERSCHEINFILTER)),
    seite: z.optional(z.int().check(z.minimum(1), z.maximum(10_000_000))),
  }),
  loaderDeps: ({ search }) => ({ ...search, suche: search.suche?.trim().slice(0, 100) || undefined }),
  loader: ({ deps }) => getDeliveryNoteList({ data: { search: deps.suche, page: deps.seite, status: deps.status, von: deps.von, bis: deps.bis } }),
  head: () => ({ meta: [{ title: tabTitel("Lieferscheine") }], links: [{ rel: "stylesheet", href: aktionenStyles }] }),
  component: DeliveryNotesPage,
});

/** Alle Lieferscheine (#2927); „Neuer Lieferschein“ legt einen freien Entwurf ohne Auftragsbestätigung an (#390) */
function DeliveryNotesPage() {
  const { data, total, unfilteredTotal: alle, limit, offset } = Route.useLoaderData();
  const { suche, status, von, bis } = Route.useSearch();
  const navigate = Route.useNavigate();
  // Gesucht wird mit dem gekürzten Text, nicht mit dem rohen aus der Adresse
  const { suche: gesucht } = Route.useLoaderDeps();
  // Gesucht wird auf dem Server; die Adresse bekommt den Text nach einer kurzen Pause, eine neue Suche beginnt auf Seite 1
  const [query, setQuery] = useTextInAdresse(
    suche,
    (suche) => void navigate({ search: (prev) => ({ ...prev, suche, seite: undefined }), replace: true, resetScroll: false }),
    "suche",
    100,
  );
  const neu = useServerFn(newFreeDeliveryNote);
  const deleteNote = useServerFn(removeDeliveryNote);
  const { busy, notice, run } = useAction();
  const onNeu = () =>
    run(async () => {
      const draft = await neu();
      await navigate({ to: "/lieferscheine/$id", params: { id: draft.id } });
    });
  const loeschen = useEntwurfLoeschen((id) => deleteNote({ data: id }), run);
  const neuKnopf = (
    <button type="button" className="btn btn-primary" onClick={() => void onNeu()} disabled={busy}>
      Neuer Lieferschein
    </button>
  );
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/lieferscheine")}</div>
          <h1>Lieferscheine</h1>
        </div>
        <div className="actions">
          {alle > 0 && <LieferscheineAbrechnenKnopf />}
          {neuKnopf}
        </div>
      </div>
      <NoticeBanner notice={notice} />
      {alle > 0 && (
        <FilterLeiste label="Lieferscheine filtern" zaehler={zaehlerText(total, alle, LIEFERSCHEINE)} hoechstens={zaehlerHoechstens(alle, LIEFERSCHEINE)}>
          <FilterSuche label="Lieferscheine durchsuchen" placeholder="Suchen: Nummer, Kunde oder Bezug" value={query} maxLength={100} onChange={setQuery} />
          <ZeitraumPicker
            zeitraum={{ von, bis }}
            onChange={(z) => void navigate({ search: (prev) => ({ ...prev, von: z.von, bis: z.bis, seite: undefined }), resetScroll: false })}
          />
          <StandChips liste="/lieferscheine" namen={LIEFERSCHEINFILTER_NAME} />
        </FilterLeiste>
      )}
      <section className="card" aria-label="Liste der Lieferscheine">
        {alle === 0 ? (
          <>
            <p className="muted" style={{ margin: 0 }}>
              Hier stehen deine Lieferscheine. Einen Lieferschein zu einer Auftragsbestätigung oder Rechnung legst du dort an, einen ohne Bezug hier, etwa für
              ein Leihgerät.
            </p>
            <div style={{ alignSelf: "flex-start" }}>{neuKnopf}</div>
          </>
        ) : total === 0 ? (
          <KeineTreffer
            liste="/lieferscheine"
            keine="Kein Lieferschein"
            query={gesucht}
            stand={status && LIEFERSCHEINFILTER_NAME[status]}
            zeitraum={{ von, bis }}
            onReset={() => setQuery("")}
          />
        ) : (
          <LieferscheineTabelle rows={data} onLoeschen={(id) => loeschen.fragen({ id })} />
        )}
        <Seitenwahl liste="/lieferscheine" label="Seiten der Lieferscheine" stand={{ total, limit, offset }} />
      </section>
      <EntwurfLoeschenDialog loeschen={loeschen}>Der Entwurf verschwindet, eine Nummer ist noch nicht vergeben.</EntwurfLoeschenDialog>
    </>
  );
}
