import { DELIVERY_NOTE_FOOTER_MAX } from "@haben/core";
import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { ActionBar } from "../../../components/ActionBar.tsx";
import { BelegText } from "../../../components/BelegText.tsx";
import { FINALIZE_HINT } from "../../../components/InvoiceEditorHinweise.tsx";
import { ActionBarPreviewButton, PreviewButton, PreviewLayout, useDocumentPreview } from "../../../components/DocumentPreview.tsx";
import { ConfirmDialog } from "../../../components/ConfirmDialog.tsx";
import { DatumFeld } from "../../../components/DatumFeld.tsx";
import { EditorHeaderGrid } from "../../../components/EditorHeaderGrid.tsx";
import { Field } from "../../../components/Field.tsx";
import { type ActionMenuItem, MoreActionsMenu } from "../../../components/MoreActionsMenu.tsx";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { RenderedSheet } from "../../../components/RenderedSheet.tsx";
import { VerlassenNachfragen } from "../../../components/VerlassenNachfragen.tsx";
import { BillingStatus } from "../../../components/QuoteStatus.tsx";
import { ERSTES_DATUM, LETZTES_DATUM } from "../../../lib/jahre.ts";
import { useAction } from "../../../lib/use-action.ts";
import { useFokusNachSperre } from "../../../lib/use-fokus-nach-sperre.ts";
import { datumFehler } from "../../../lib/use-submit-check.ts";
import { finalizeDeliveryNoteDraft, getDeliveryNoteDetail, removeDeliveryNote, renderDeliveryNotePreview } from "../../../server/functions/delivery-notes.ts";
import { KorrekturHinweis } from "./-lieferschein-korrigieren.tsx";
import { useUnsaved } from "./-ungespeichert.ts";

/*
 * Rahmen beider Lieferschein-Entwürfe (#3119), zur Auftragsbestätigung ($id.tsx) und frei (#390, -freier-entwurf.tsx), nach
 * dem Muster der Beleg-Editoren (DESIGN.md, #355): Vorschau, Speichern, Festschreiben und ⋯ mit „Entwurf löschen“ im Seitenkopf,
 * unter 861 px in der Leiste unten; Karte „Lieferscheindaten“ mit Empfänger, Datum, Lieferdatum und Lieferanschrift, Karte
 * „Positionen“ mit dem Fußtext; daneben die Vorschau aus dem Stand des Formulars (`DraftSheet`). Empfänger, Lieferanschrift
 * und Positionen bringt der Entwurf mit, alles andere steht nur hier. Wie im Rechnungseditor ist „Entwurf speichern“ gesperrt,
 * solange der Stand dem gespeicherten gleicht, und mit Änderungen fragt das Verlassen nach (`VerlassenNachfragen`, #2550).
 */

type Detail = Awaited<ReturnType<typeof getDeliveryNoteDetail>>;
type HeaderKey = "issueDate" | "deliveryDate";

const FORM_ID = "lieferschein-entwurf";
const FINALIZE_HINT_ID = "lieferschein-festschreiben-hinweis";

/** Datum, Lieferdatum und Hinweis, in beiden Entwürfen gleich */
export function useDraftHeader(data: Detail) {
  const [issueDate, setIssueDate] = useState(data.issueDate);
  const [deliveryDate, setDeliveryDate] = useState(data.deliveryDate);
  const [note, setNote] = useState(data.note);
  return {
    ...{ issueDate, setIssueDate, deliveryDate, setDeliveryDate, note, setNote },
    errors: {
      issueDate: datumFehler(issueDate, ERSTES_DATUM, LETZTES_DATUM),
      deliveryDate: datumFehler(deliveryDate, ERSTES_DATUM, LETZTES_DATUM),
    } satisfies Record<HeaderKey, string | null>,
    values: () => ({ issueDate, deliveryDate, note }),
  };
}

export type DraftHeader = ReturnType<typeof useDraftHeader>;

export const deliveryNoteTitle = (data: Detail) =>
  data.number ? `Lieferschein ${data.number}` : data.replaces ? "Lieferscheinkorrektur" : "Lieferscheinentwurf";

/**
 * Nach dem Festschreiben ersetzt die Seite den Entwurf samt Kopf; die neue Überschrift mit der Nummer nimmt dann den Fokus.
 * Der Merker trägt die Kennung des Entwurfs über das Neuladen der Daten hinweg, damit nur dieser Lieferschein ihn liest. Er
 * liegt im Speicher der Seite, nicht im Browserspeicher: Ein gesperrter Speicher darf nach dem Festschreiben nicht werfen.
 */
const focusTitleAfterFinalize = new Set<string>();

/** Seitenkopf jedes Lieferscheins: Bezug, Titel mit Status, rechts die Aktionen */
export function DeliveryNoteHead({ data, actions, titleRef }: { data: Detail; actions?: ReactNode; titleRef?: RefObject<HTMLHeadingElement | null> }) {
  const ownTitle = useRef<HTMLHeadingElement>(null);
  const title = titleRef ?? ownTitle;
  useEffect(() => {
    if (data.status !== "final" || !focusTitleAfterFinalize.delete(data.id)) return;
    title.current?.focus();
  }, [data.status, data.id, title]);
  return (
    <div className="page-head">
      <div>
        <div className="eyebrow">
          {data.confirmation ? (
            <>
              <Link to="/auftragsbestaetigungen/$id" params={{ id: data.confirmation.id }}>
                Auftragsbestätigung {data.confirmation.number}
              </Link>{" "}
              › Lieferschein
            </>
          ) : data.invoice ? (
            <>
              <Link to="/rechnungen/$id" params={{ id: data.invoice.id }}>
                Rechnung {data.invoice.number}
              </Link>{" "}
              › Lieferschein
            </>
          ) : (
            // Freier Lieferschein ohne Auftragsbestätigung (#390)
            <Link to="/lieferscheine">Lieferscheine</Link>
          )}
        </div>
        <div className="title-with-status">
          <h1 ref={title} tabIndex={-1}>
            {deliveryNoteTitle(data)}
          </h1>
          <BillingStatus
            cancelled={data.status === "final" && data.cancelled !== null}
            replaced={data.status === "final" && data.replacedBy !== null}
            final={data.status === "final"}
          />
        </div>
      </div>
      {actions && <div className="actions editor-actions">{actions}</div>}
    </div>
  );
}

/** Was die Vorschau setzt: den Stand des Formulars, oder warum es gerade keinen gibt */
export type DraftPreview = { draft: unknown } | { missing: string };

/**
 * Blatt des Entwurfs aus dem Stand des Formulars, nicht gespeichert (#3119). Fehlt etwas, bleibt das zuletzt gesetzte Blatt
 * stehen und sagt, dass es nicht mehr dem Formular entspricht; vor dem ersten Blatt steht nur, was fehlt
 */
export function DraftSheet({ id, preview }: { id: string; preview: DraftPreview }) {
  const last = useRef<unknown>(null);
  if ("draft" in preview) last.current = preview.draft;
  if (last.current === null) {
    return (
      <p className="muted" style={{ margin: 0 }}>
        {"missing" in preview && preview.missing}
      </p>
    );
  }
  const note = "missing" in preview && (
    <p className="small muted" role="status" style={{ margin: 0 }}>
      Das Blatt zeigt den letzten vollständigen Stand, bis die Angaben stimmen.
    </p>
  );
  return (
    <RenderedSheet label="Vorschau des Lieferscheins" render={renderDeliveryNotePreview} input={{ id, draft: last.current }} revision={null} note={note} />
  );
}

/** Hinweis, solange ein Datum oder eine andere Angabe nicht stimmt */
export const PREVIEW_INCOMPLETE = "Das Blatt erscheint, sobald die Angaben stimmen.";

type Check<K extends string> = {
  form: (element: HTMLElement | null) => void;
  error: (key: K) => string | undefined;
  check: (ohne?: readonly K[]) => boolean;
};

export function DraftFrame<K extends string>(props: {
  data: Detail;
  header: DraftHeader;
  check: Check<K | HeaderKey>;
  /** Was erst das Festschreiben braucht, nicht das Speichern (freier Entwurf ohne Empfänger) */
  finalizeOnly?: readonly K[];
  /**
   * Die Eingaben, wie sie im Formular stehen; weichen sie vom zuletzt gespeicherten Stand ab, ist der Entwurf geändert.
   * Nicht erst das, was `save` schickt: Eine geleerte Menge würde dort wieder 0 und ginge ohne Rückfrage verloren
   */
  inputs: unknown;
  /** Speichert den ganzen Entwurf und gibt seinen neuen Stand zurück; vor dem Festschreiben mit dem gezeigten Stand als `basis` (draft-version.ts) */
  save: (basis?: string) => Promise<{ version: string }>;
  /** Stand für die Vorschau wie beim Speichern, nur was sich setzen lässt, oder was dafür fehlt */
  preview: DraftPreview;
  /** Wohin es nach dem Löschen geht, mit `ignoreBlocker`: Der gelöschte Entwurf fragt nicht nach ungespeicherten Änderungen */
  afterDelete: () => Promise<unknown>;
  /** Empfänger vor Datum und Lieferdatum, als Felder im Raster der Karte */
  recipient?: ReactNode;
  deliveryAddress: ReactNode;
  /** Hinweis am Lieferdatum, etwa wenn die Rechnung einen anderen Monat nennt */
  deliveryDateHint?: string | undefined;
  /** Kunde, dessen Textbausteine im Fußtext zuerst stehen */
  contactId: string | null;
  lines: ReactNode;
  /** Angaben und Text der Rückfrage vor dem Festschreiben */
  finalizeFacts: { label: string; value: string }[];
  finalizeText: ReactNode;
  /** Was das Festschreiben einer Korrektur sonst noch tut */
  correctionSuffix?: string;
}) {
  const { data, header, check } = props;
  const router = useRouter();
  const remove = useServerFn(removeDeliveryNote);
  const finalize = useServerFn(finalizeDeliveryNoteDraft);
  const { busy, notice, run } = useAction();
  useFokusNachSperre(busy);
  const unsaved = useUnsaved(props.inputs, busy);
  const [confirm, setConfirm] = useState<"delete" | "finalize" | null>(null);
  /** Stand, den das Formular zeigt: geladen, danach vom eigenen Speichern; festgeschrieben wird nur er (draft-version.ts) */
  const shownVersion = useRef(data.version);
  const preview = useDocumentPreview();
  const datesValid = !header.errors.issueDate && !header.errors.deliveryDate;
  const persist = async (basis?: string) => {
    const { version } = await props.save(basis);
    shownVersion.current = version;
    unsaved.markSaved();
    return version;
  };

  const onSave = () =>
    check.check(props.finalizeOnly) &&
    run(async () => {
      await persist();
      await router.invalidate();
      unsaved.focusTitleAfterSave();
    }, "Entwurf gespeichert.");
  const onFinalize = () =>
    run(async () => {
      setConfirm(null);
      const version = await persist(shownVersion.current ?? undefined);
      await finalize({ data: { id: data.id, version } }).catch(async (error) => {
        await reloadIfReachable(data.id, () => router.invalidate());
        throw error;
      });
      focusTitleAfterFinalize.add(data.id);
      await router.invalidate();
    });
  const onDelete = () =>
    run(async () => {
      setConfirm(null);
      await remove({ data: data.id });
      await props.afterDelete();
    });

  const menu: ActionMenuItem[] = [{ key: "loeschen", label: "Entwurf löschen", danger: true, disabled: busy, onSelect: () => setConfirm("delete") }];
  const saveButton = (
    // Gesperrt, solange nichts geändert ist (DESIGN.md: Gesperrte Knöpfe), wie im Rechnungseditor
    <button type="submit" form={FORM_ID} className="btn" disabled={busy || !unsaved.changed}>
      Entwurf speichern
    </button>
  );
  const finalizeButton = (
    <button
      type="button"
      className="btn btn-primary"
      title={FINALIZE_HINT}
      aria-describedby={FINALIZE_HINT_ID}
      disabled={busy}
      onClick={() => check.check() && setConfirm("finalize")}
    >
      Festschreiben
    </button>
  );

  return (
    <>
      <VerlassenNachfragen geaendert={unsaved.changed} />
      <DeliveryNoteHead
        data={data}
        titleRef={unsaved.title}
        actions={
          <>
            <PreviewButton preview={preview} />
            {saveButton}
            {finalizeButton}
            <MoreActionsMenu items={menu} />
          </>
        }
      />
      <span id={FINALIZE_HINT_ID} className="visually-hidden">
        {FINALIZE_HINT}
      </span>
      <PreviewLayout
        preview={preview}
        label="Vorschau"
        caption="PDF"
        sheet={<DraftSheet id={data.id} preview={datesValid ? props.preview : { missing: PREVIEW_INCOMPLETE }} />}
      >
        <form
          id={FORM_ID}
          ref={check.form}
          noValidate
          className="stack"
          aria-label="Lieferscheinentwurf"
          onSubmit={(e) => {
            e.preventDefault();
            void onSave();
          }}
        >
          <NoticeBanner notice={notice} />
          {data.replaces && <KorrekturHinweis replaces={data.replaces} zusatz={props.correctionSuffix} />}
          <fieldset className="fieldset-plain stack" disabled={busy}>
            <DraftCards {...props} />
          </fieldset>
        </form>
      </PreviewLayout>
      <DraftConfirmations
        confirm={confirm}
        close={() => setConfirm(null)}
        onFinalize={onFinalize}
        onDelete={onDelete}
        finalizeFacts={props.finalizeFacts}
        finalizeText={props.finalizeText}
      />
      {/* Am Handy: ⋯ links wie am Beleg, die Hauptaktion rechts */}
      <ActionBar>
        <MoreActionsMenu items={menu} />
        <ActionBarPreviewButton preview={preview} />
        {saveButton}
        {finalizeButton}
      </ActionBar>
    </>
  );
}

/** Die beiden Karten des Entwurfs: wer und wann, dann Positionen mit dem Fußtext */
function DraftCards<K extends string>(props: Parameters<typeof DraftFrame<K>>[0]) {
  const { data, header, check } = props;
  const [footerOpen, setFooterOpen] = useState(header.note !== "");
  return (
    <>
      <section className="card" aria-labelledby="lieferscheindaten">
        <h2 id="lieferscheindaten">Lieferscheindaten</h2>
        <EditorHeaderGrid>
          {props.recipient}
          <Field className="ek-halb" label="Datum" error={check.error("issueDate")}>
            {(control) => <DatumFeld {...control} min={ERSTES_DATUM} max={LETZTES_DATUM} value={header.issueDate} onChange={header.setIssueDate} required />}
          </Field>
          <Field className="ek-halb" label="Lieferdatum" hint={props.deliveryDateHint} announceHint error={check.error("deliveryDate")}>
            {(control) => (
              <DatumFeld {...control} min={ERSTES_DATUM} max={LETZTES_DATUM} value={header.deliveryDate} onChange={header.setDeliveryDate} required />
            )}
          </Field>
          {props.deliveryAddress}
        </EditorHeaderGrid>
      </section>
      <section className="card" aria-labelledby="lieferschein-positionen">
        <h2 id="lieferschein-positionen">Positionen</h2>
        {props.lines}
        {/* Fußtext wie in Rechnung und Auftragsbestätigung; einen Kopftext hat der Lieferschein nicht, Platzhalter auch nicht */}
        <BelegText
          art="fuss"
          label="Fußtext unter den Positionen"
          offen={footerOpen}
          onOeffnen={() => setFooterOpen(true)}
          value={header.note}
          onChange={header.setNote}
          blocks={data.textBlocks}
          contactId={props.contactId}
          placeholders={[]}
          maxLength={DELIVERY_NOTE_FOOTER_MAX}
        />
      </section>
    </>
  );
}

/**
 * Scheitert das Festschreiben, ist der Entwurf schon gespeichert; ohne Neuladen zeigte er beim Wiederkommen den Stand davor.
 * Neu geladen wird nur, wenn der Server antwortet: Scheitert das Laden, ersetzt der Router Formular und Meldung durch seine
 * Fehlerseite
 */
async function reloadIfReachable(id: string, reload: () => Promise<unknown>) {
  const reachable = await getDeliveryNoteDetail({ data: id }).then(
    () => true,
    () => false,
  );
  if (reachable) await reload();
}

/** Rückfragen vor dem Festschreiben und dem Löschen des Entwurfs */
function DraftConfirmations(props: {
  confirm: "delete" | "finalize" | null;
  close: () => void;
  onFinalize: () => unknown;
  onDelete: () => unknown;
  finalizeFacts: { label: string; value: string }[];
  finalizeText: ReactNode;
}) {
  return (
    <>
      <ConfirmDialog
        open={props.confirm === "finalize"}
        title="Lieferschein festschreiben?"
        confirmLabel="Festschreiben"
        facts={props.finalizeFacts}
        onConfirm={() => void props.onFinalize()}
        onClose={props.close}
      >
        Er bekommt die nächste Nummer und bleibt danach unverändert. {props.finalizeText}
      </ConfirmDialog>
      <ConfirmDialog
        open={props.confirm === "delete"}
        title="Entwurf löschen?"
        confirmLabel="Entwurf löschen"
        danger
        onConfirm={() => void props.onDelete()}
        onClose={props.close}
      >
        Der Entwurf verschwindet, eine Nummer ist noch nicht vergeben.
      </ConfirmDialog>
    </>
  );
}
