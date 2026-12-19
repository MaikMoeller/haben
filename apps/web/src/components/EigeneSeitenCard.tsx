import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState, type FormEvent } from "react";
import { type EigeneSeiteNav as Page, vomBetreiber } from "../lib/navigation.ts";
import { useAction } from "../lib/use-action.ts";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { checkCustomPageEmbeddingFn, deleteCustomPageFn, saveCustomPage } from "../server/functions/eigene-seiten.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { EigeneSeiteLink } from "./EigeneSeiteLink.tsx";
import { Select } from "./Select.tsx";
import { Field } from "./Field.tsx";
import { nachPruefung } from "../lib/felder-pruefen.ts";
import { NewTabLink } from "./NewTabLink.tsx";

type PageInput = Pick<Page, "name" | "url" | "position" | "openMode">;

const POSITIONS = [
  { value: "after", label: "Hinter der Navigation" },
  { value: "before", label: "Vor der Navigation" },
];
const OPEN_MODES = [
  { value: "frame", label: "In Haben, neben dem Menü" },
  { value: "new_tab", label: "In neuem Tab" },
  { value: "same_tab", label: "Im selben Tab" },
];

export const EIGENE_SEITEN_DOCS = "https://haben.app/eigene-seiten.html";

/** Einstellungen → Eigene Seiten (#199): Menüeinträge für Seiten außerhalb von Haben anlegen, ändern und löschen */
export function EigeneSeitenCard({ pages }: { pages: Page[] }) {
  const router = useRouter();
  const save = useServerFn(saveCustomPage);
  const remove = useServerFn(deleteCustomPageFn);
  const { busy, notice, run } = useAction();
  // Die Seite, die gerade im Formular steht; null = neue Seite
  const [editing, setEditing] = useState<Page | null>(null);
  const [removing, setRemoving] = useState<Page | null>(null);
  const [saved, setSaved] = useState(0);

  function savePage(page: PageInput) {
    void run(
      async () => {
        await save({ data: { id: editing?.id ?? null, page } });
        setEditing(null);
        // Auch nach dem Anlegen die Auswahl im Formular zurücksetzen.
        setSaved((count) => count + 1);
        // Lädt auch das Menü neu (_app lädt die eigenen Seiten in beforeLoad)
        await router.invalidate();
      },
      editing ? "Seite gespeichert." : "Seite angelegt. Sie steht jetzt im Menü.",
    );
  }

  function deleteNow(page: Page) {
    void run(async () => {
      await remove({ data: { id: page.id } });
      if (editing?.id === page.id) setEditing(null);
      await router.invalidate();
    }, "Seite entfernt.");
  }

  return (
    <section className="card" aria-labelledby="eigene-seiten-heading">
      <h2 id="eigene-seiten-heading">Eigene Seiten</h2>
      <ConfirmDialog
        open={removing !== null}
        title={`„${removing?.name}“ aus dem Menü entfernen?`}
        confirmLabel="Entfernen"
        danger
        onConfirm={() => removing && deleteNow(removing)}
        onClose={() => setRemoving(null)}
      >
        <p>Die Seite selbst bleibt, wo sie ist.</p>
      </ConfirmDialog>
      <p className="small muted" style={{ margin: 0, maxWidth: 760 }}>
        Verlinke eigene Werkzeuge im Menü, etwa ein Kundenportal oder eine Bestellübersicht aus n8n. Nur Inhaber sehen eigene Seiten.
        {pages.some(vomBetreiber) && " Die Links des Betreibers sieht auch die Steuerberatung."}
      </p>
      {/* Ein Element: .banner ist ein Flex-Container und setzte Text und Links sonst in Spalten */}
      <div className="banner banner-info" style={{ maxWidth: 760 }}>
        <span>
          Nutze einen anderen Hostnamen als für Haben. Bei gleichem Hostnamen kann der Browser das Sitzungscookie auch an einen anderen Port senden. Für Daten
          aus Haben braucht die Seite einen eigenen API-Token (
          <Link to="/einstellungen" search={{ bereich: "ki" }}>
            KI-Assistenten und API
          </Link>
          ). Für die Ansicht in Haben muss sie das Einbetten erlauben. <NewTabLink href={EIGENE_SEITEN_DOCS}>Anleitung</NewTabLink>
        </span>
      </div>

      {pages.length === 0 ? (
        <p className="small muted" style={{ margin: 0 }}>
          Noch keine eigene Seite.
        </p>
      ) : (
        <div>
          {pages.map((page) => (
            <div key={page.id} className="history-row">
              <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                <EigeneSeiteLink seite={page} />
                <span className="small muted mono" style={{ overflowWrap: "anywhere" }}>
                  {page.url}
                </span>
                <span className="small muted">
                  {page.position === "before" ? "Vor der Navigation" : "Hinter der Navigation"} ·{" "}
                  <span>{page.openMode === "new_tab" ? "Öffnet in neuem Tab" : page.openMode === "same_tab" ? "Öffnet im selben Tab" : "Öffnet in Haben"}</span>
                </span>
              </div>
              {vomBetreiber(page) ? (
                <span className="small muted">Vom Betreiber vorgegeben</span>
              ) : (
                <div className="actions">
                  <button type="button" className="btn" disabled={busy} onClick={() => setEditing(page)} aria-label={`${page.name} bearbeiten`}>
                    Bearbeiten
                  </button>
                  <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setRemoving(page)} aria-label={`${page.name} entfernen`}>
                    Entfernen
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <PageForm key={editing?.id ?? `neu-${saved}`} editing={editing} busy={busy} onSave={savePage} onCancel={() => setEditing(null)} />
      <NoticeBanner notice={notice} />
    </section>
  );
}

interface PageFormProps {
  editing: Page | null;
  busy: boolean;
  onSave: (page: PageInput) => void;
  onCancel: () => void;
}

function PageForm({ editing, busy, onSave, onCancel }: PageFormProps) {
  const [url, setUrl] = useState(editing?.url ?? "");
  const [openMode, setOpenMode] = useState(editing?.openMode ?? "frame");
  const [position, setPosition] = useState(editing?.position ?? "after");
  const result = useEmbedding(openMode === "frame" ? url.trim() : "");

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = new FormData(event.currentTarget).get("name");
    onSave({ name: String(name ?? ""), url, position, openMode });
  }

  return (
    <form noValidate className="form-grid" onSubmit={nachPruefung(onSubmit)} aria-label={editing ? `${editing.name} bearbeiten` : "Neue eigene Seite"}>
      <Field label="Name im Menü">
        {(control) => <input {...control} name="name" required maxLength={40} defaultValue={editing?.name} placeholder="Bestellungen" />}
      </Field>
      <Field label="Adresse" style={{ gridColumn: "1 / -1" }}>
        {(control) => (
          <input
            {...control}
            name="url"
            type="url"
            required
            maxLength={2000}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://n8n.example.de/webhook/bestellungen"
          />
        )}
      </Field>
      <Field label="Position">
        {(control) => <Select {...control} value={position} options={POSITIONS} onChange={(value) => setPosition(value as Page["position"])} />}
      </Field>
      <Field label="Öffnen" hint={<EmbeddingHint open={openMode} result={result} />} announceHint>
        {(control) => <Select {...control} value={openMode} options={OPEN_MODES} onChange={(value) => setOpenMode(value as Page["openMode"])} />}
      </Field>
      {result?.status === "blocked" && (
        <div className="banner banner-warn" role="status" style={{ gridColumn: "1 / -1" }}>
          <span>
            Diese Seite verbietet das Einbetten ({result.header}). Wähle „In neuem Tab“ oder „Im selben Tab“ oder erlaube Haben das Einbetten.{" "}
            <NewTabLink href={`${EIGENE_SEITEN_DOCS}#was-die-seite-können-muss`}>Wie das geht</NewTabLink>
          </span>
        </div>
      )}
      <div className="actions" style={{ gridColumn: "1 / -1" }}>
        {editing && (
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            Abbrechen
          </button>
        )}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {editing ? "Speichern" : "Seite hinzufügen"}
        </button>
      </div>
    </form>
  );
}

type Embedding = Awaited<ReturnType<typeof checkCustomPageEmbeddingFn>>;

function useEmbedding(trimmed: string) {
  const check = useServerFn(checkCustomPageEmbeddingFn);
  // Die zuletzt geprüfte Adresse mit Ergebnis; null = noch nicht geprüft oder Prüfung läuft
  const [checked, setChecked] = useState<{ url: string; result: Embedding | null } | null>(null);

  useEffect(() => {
    if (!URL.canParse(trimmed)) return;
    let current = true;
    // Erst prüfen, wenn das Tippen ruht; jede Prüfung ruft die Seite einmal auf
    const timer = setTimeout(() => {
      setChecked({ url: trimmed, result: null });
      check({ data: { url: trimmed } })
        .then((result) => current && setChecked({ url: trimmed, result }))
        // Ungültige Adresse: die Meldung kommt beim Speichern
        .catch(() => current && setChecked(null));
    }, 600);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [trimmed, check]);

  return checked?.url === trimmed ? checked.result : undefined;
}

function EmbeddingHint({ open, result }: { open: Page["openMode"]; result: Embedding | null | undefined }) {
  if (open === "same_tab") return "Du verlässt Haben. Mit der Zurück-Taste des Browsers kommst du zurück.";
  if (open === "new_tab") return "Der Menüeintrag öffnet die Seite in einem neuen Tab, ohne Rahmen. Das geht mit jeder Seite.";
  if (result === null) return "Prüfe, ob die Seite das Einbetten erlaubt …";
  if (result?.status === "allowed") return "Die Seite erlaubt das Einbetten.";
  if (result?.status === "unknown") return "Haben erreicht die Seite nicht. Ob sie sich einbetten lässt, siehst du nach dem Speichern im Menü.";
  if (result?.status === "blocked") return "Die Seite lässt sich nicht einbetten.";
  return "Die Seite erscheint im Rahmen neben dem Menü. Manche Seiten verbieten das; Haben prüft es nach der Eingabe der Adresse.";
}
