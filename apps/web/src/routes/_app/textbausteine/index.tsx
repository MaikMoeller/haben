import { tabTitel } from "../../../lib/tab-titel.ts";
import { Link, createFileRoute, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { errorMessage } from "../../../lib/format.ts";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { FormattedText } from "../../../components/FormattedText.tsx";
import type { Notice } from "../../../lib/use-action.ts";
import { archiveTextBlock, getTextBlocks, removeTextBlock } from "../../../server/functions/text-blocks.ts";
import { ConfirmDialog } from "../../../components/ConfirmDialog.tsx";
import { menueGruppe } from "../../../lib/menue-gruppe.ts";
import { neuParam, useNeuAusAdresse } from "../../../lib/use-neu-aus-adresse.ts";
import { FilterLeiste, FilterSuche, useTextInAdresse, zaehlerText } from "../../../components/ListenFilter.tsx";
import { textInAdresse } from "../../../lib/text-in-adresse.ts";
import { z } from "zod/mini";
import { type Block, STANDARD_LABEL, TextBlockForm } from "./-formular.tsx";

export const Route = createFileRoute("/_app/textbausteine/")({
  // neu=1: „Neuer Textbaustein“ aus der Schnellsuche (#1052)
  validateSearch: z.object({ neu: neuParam, archiv: z.optional(z.boolean()), suche: z.optional(textInAdresse(z.string())) }),
  loader: () => getTextBlocks(),
  head: () => ({ meta: [{ title: tabTitel("Textbausteine") }] }),
  component: TextBlocksPage,
});

const KIND_LABEL = { kopf: "Kopftext", fuss: "Fußtext" } as const;

function Archivwahl({ showArchived, query }: { showArchived: boolean; query: string }) {
  return (
    <nav className="chip-row" aria-label="Archivstatus">
      {[false, true].map((archiv) => (
        <Link
          key={String(archiv)}
          to="/textbausteine"
          search={{ archiv: archiv || undefined, suche: query || undefined }}
          activeOptions={{ explicitUndefined: true }}
          className={archiv === showArchived ? "chip active" : "chip"}
          aria-current={archiv === showArchived ? "page" : undefined}
        >
          {archiv ? "Archiviert" : "Aktiv"}
        </Link>
      ))}
    </nav>
  );
}

function TextBlocksPage() {
  const { blocks, contacts, markenprofile } = Route.useLoaderData();
  const router = useRouter();
  const archive = useServerFn(archiveTextBlock);
  const remove = useServerFn(removeTextBlock);
  const [editing, setEditing] = useState<Block | null>(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const { archiv: showArchived = false, suche } = Route.useSearch();
  const navigate = Route.useNavigate();
  const [query, setQuery] = useTextInAdresse(suche, (suche) => void navigate({ search: (prev) => ({ ...prev, suche }), replace: true, resetScroll: false }));
  const [deleting, setDeleting] = useState<Block | null>(null);
  const needle = query.trim().toLowerCase();
  const shown = blocks.filter(
    (a) => Boolean(a.archivedAt) === showArchived && (!needle || [a.name, a.text].some((text) => text?.toLowerCase().includes(needle))),
  );

  const contactName = (id: string | null) => (id ? (contacts.find((c) => c.id === id)?.name ?? "Archivierter Kontakt") : "Alle Kunden");

  async function toggleArchive(block: Block) {
    try {
      await archive({ data: { id: block.id, archived: !block.archivedAt } });
      await router.invalidate();
      setNotice({ tone: "ok", text: block.archivedAt ? "Textbaustein wieder aktiv." : "Textbaustein archiviert." });
    } catch (e) {
      setNotice({ tone: "danger", text: errorMessage(e) });
    }
  }

  async function deleteBlock(block: Block) {
    try {
      await remove({ data: { id: block.id } });
      // Ein offenes Formular dieses Bausteins speicherte sonst ins Leere
      if (editing?.id === block.id) setEditing(null);
      await router.invalidate();
      setNotice({ tone: "ok", text: "Textbaustein gelöscht." });
    } catch (e) {
      setNotice({ tone: "danger", text: errorMessage(e) });
    }
  }

  const formOpen = creating || editing !== null;
  const neu = () => {
    setEditing(null);
    setCreating(true);
    setNotice(null);
  };
  useNeuAusAdresse(neu, formOpen);
  const newButton = (
    <button type="button" className="btn btn-primary" onClick={neu}>
      Neuer Textbaustein
    </button>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/textbausteine")}</div>
          <h1>Textbausteine</h1>
        </div>
        {!formOpen && <div className="actions">{newButton}</div>}
      </div>
      <p className="muted small" style={{ margin: 0, maxWidth: 760 }}>
        Kopf- und Fußtexte legst du einmal an und fügst sie in Rechnung, Angebot oder wiederkehrender Rechnung mit „Textbaustein einfügen“ ein. Eingefügt wird
        eine Kopie: Sie lässt sich im Beleg noch anpassen, und spätere Änderungen am Baustein ändern keine geschriebene Rechnung. Als „Standard für“ eine
        Belegart füllt ein Baustein neue Belege dieser Art von selbst vor.
      </p>
      <div className="stack" style={{ gap: 16 }}>
        {formOpen && (
          <TextBlockForm
            key={editing?.id ?? "neu"}
            block={editing}
            contacts={contacts}
            markenprofile={markenprofile}
            onDone={(n) => {
              setEditing(null);
              setCreating(false);
              setNotice(n);
            }}
          />
        )}
        <NoticeBanner notice={notice} />
        {blocks.length > 0 && (
          <FilterLeiste label="Textbausteine filtern" zaehler={zaehlerText(shown.length, blocks.length, ["Textbaustein", "Textbausteine", "Textbausteinen"])}>
            <FilterSuche label="Textbausteine durchsuchen" placeholder="Suchen: Bezeichnung oder Text" value={query} onChange={setQuery} />
            <Archivwahl showArchived={showArchived} query={query} />
          </FilterLeiste>
        )}
        <section className="card" aria-label="Textbausteine">
          {shown.length === 0 ? (
            <>
              <p className="muted" style={{ margin: 0 }}>
                {needle
                  ? "Keine passenden Textbausteine."
                  : showArchived
                    ? "Keine archivierten Textbausteine."
                    : "Hier stehen deine Kopf- und Fußtexte für Rechnungen und andere Belege."}
                {(needle || showArchived) && (
                  <>
                    {" "}
                    <Link
                      to="/textbausteine"
                      onClick={(event) => {
                        if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) setQuery("");
                      }}
                    >
                      Filter zurücksetzen
                    </Link>
                  </>
                )}
              </p>
              {!needle && !showArchived && !formOpen && <div style={{ alignSelf: "flex-start" }}>{newButton}</div>}
            </>
          ) : (
            <div className="table">
              {shown.map((b) => (
                <TextBlockRow
                  key={b.id}
                  block={b}
                  contactName={contactName(b.contactId)}
                  marke={markenprofile.find((p) => p.id === b.letterheadProfileId)?.name}
                  onEdit={() => {
                    setCreating(false);
                    setEditing(b);
                  }}
                  onArchive={() => void toggleArchive(b)}
                  onDelete={() => setDeleting(b)}
                />
              ))}
            </div>
          )}
        </section>
      </div>
      <TextBlockLoeschen block={deleting} loeschen={(b) => void deleteBlock(b)} schliessen={() => setDeleting(null)} />
    </>
  );
}

/** Eine Zeile der Liste: Bezeichnung, Art, Kunde, Standard und Text, rechts Bearbeiten, Archivieren bzw. Wiederherstellen und Löschen */
function TextBlockRow({
  block: b,
  contactName,
  marke,
  onEdit,
  onArchive,
  onDelete,
}: {
  block: Block;
  contactName: string;
  /** Markenprofil, für das der Standard gilt (#245); fehlt = für alle */
  marke: string | undefined;
  onEdit: () => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  return (
    // Am Handy reicht die Breite nicht für Text und drei Knöpfe: Die Knöpfe brechen dann unter den Text um
    <div className="table-row" style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-start" }}>
      <div style={{ minWidth: 0, flex: "1 1 16rem" }}>
        <div style={{ fontWeight: 500 }}>{b.name}</div>
        <div className="small muted">
          {KIND_LABEL[b.kind]} · {contactName}
          {b.standardFuer && (
            <strong>
              {" "}
              · Standard für {STANDARD_LABEL[b.standardFuer]}
              {marke && ` (${marke})`}
            </strong>
          )}
        </div>
        <div className="small" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", marginTop: 4 }}>
          <FormattedText text={b.text} />
        </div>
      </div>
      <div className="actions" style={{ justifyContent: "flex-end", flexWrap: "nowrap" }}>
        {!b.archivedAt && (
          <button type="button" className="btn btn-sm" onClick={onEdit} aria-label={`${b.name} bearbeiten`}>
            Bearbeiten
          </button>
        )}
        <button type="button" className="btn btn-sm" onClick={onArchive} aria-label={`${b.name} ${b.archivedAt ? "wiederherstellen" : "archivieren"}`}>
          {b.archivedAt ? "Wiederherstellen" : "Archivieren"}
        </button>
        <button type="button" className="btn btn-sm btn-danger" onClick={onDelete} aria-label={`${b.name} löschen`}>
          Löschen
        </button>
      </div>
    </div>
  );
}

/**
 * Rückfrage vor dem Löschen (#1896): Belege behalten ihre Kopie, ein Standard füllt nichts mehr vor. Nur bei einem aktiven
 * Baustein der Rat, ihn stattdessen zu archivieren; ein archivierter steht schon nicht mehr zur Auswahl und ist kein Standard.
 */
function TextBlockLoeschen({ block, loeschen, schliessen }: { block: Block | null; loeschen: (block: Block) => void; schliessen: () => void }) {
  const aktiv = block !== null && !block.archivedAt;
  return (
    <ConfirmDialog
      open={block !== null}
      title={`Textbaustein „${block?.name ?? ""}“ löschen?`}
      confirmLabel="Löschen"
      danger
      onConfirm={() => block && loeschen(block)}
      onClose={schliessen}
    >
      <p>
        {aktiv ? "Der Baustein steht danach nicht mehr zur Auswahl und lässt sich" : "Der Baustein lässt sich danach"} nicht wiederherstellen; Belege, in die du
        ihn eingefügt hast, behalten ihren Text.
        {block?.standardFuer && ` Als Standard für ${STANDARD_LABEL[block.standardFuer]} füllt er neue Belege nicht mehr vor.`}
        {aktiv && " Willst du ihn nur aus der Auswahl nehmen, archiviere ihn stattdessen."} Das Löschen steht im Änderungsprotokoll.
      </p>
    </ConfirmDialog>
  );
}
