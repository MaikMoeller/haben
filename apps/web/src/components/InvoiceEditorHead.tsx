import { Link } from "@tanstack/react-router";
import { Icon } from "./Icon.tsx";
import { FINALIZE_HINT, FINALIZE_HINT_ID, vorFestschreibenText } from "./InvoiceEditorHinweise.tsx";
import { entwurfMenue } from "./InvoiceEditorActions.tsx";
import { InvoiceReplacementNotice } from "./InvoiceReplacementNotice.tsx";
import { MoreActionsMenu } from "./MoreActionsMenu.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { PreviewButton, type DocumentPreview } from "./DocumentPreview.tsx";
import { Status } from "./Status.tsx";
import type { InvoiceEditorModel } from "./use-invoice-editor.ts";

// Kopf des Editors mit Titel und Knöpfen, darunter die Hinweise vor dem Festschreiben

export function InvoiceEditorHead({ editor, preview, onCopy }: { editor: InvoiceEditorModel; preview: DocumentPreview; onCopy: (() => void) | null }) {
  const {
    replaces,
    alreadyPaid,
    busy,
    customerNumberIssue,
    dirty,
    issues,
    kind,
    letterIssues,
    nextNumber,
    notice,
    numberLengthIssue,
    onFinalize,
    quote,
    sellerIssues,
    title,
  } = editor;
  const currentSellerIssues = alreadyPaid || (!quote && kind !== "rechnung") ? sellerIssues.filter((i) => i !== "IBAN fehlt") : sellerIssues;
  const weitere = [
    ...new Set([
      ...(customerNumberIssue ? [customerNumberIssue.replace(/\.$/, "")] : []),
      ...(numberLengthIssue ? [numberLengthIssue.replace(/\.$/, "")] : []),
      ...(dirty ? [] : issues.filter((i) => !i.startsWith("Firmendaten"))),
    ]),
  ];
  const blocking = currentSellerIssues.length + weitere.length > 0;
  return (
    <>
      <div className="page-head">
        <div>
          {/* „Entwurf“ sagt der Status neben dem Titel; der Pfad führt wie bei der festgeschriebenen Rechnung zur Liste */}
          <div className="eyebrow">
            {quote ? <Link to="/angebote">Angebote</Link> : <Link to="/rechnungen">Rechnungen</Link>} › {title}
          </div>
          {/* Wie bei der festgeschriebenen Rechnung steht der Status neben dem Titel: Der Ring zeigt, dass noch nichts festgeschrieben ist */}
          <div className="title-with-status">
            <h1>
              {title} {nextNumber}
            </h1>
            <Status draft>Entwurf</Status>
          </div>
        </div>
        <div className="actions editor-actions">
          <PreviewButton preview={preview} />
          <button type="submit" form="invoice-form" className="btn" disabled={busy || !dirty}>
            Speichern
          </button>
          <button type="button" className="btn btn-primary" title={FINALIZE_HINT} aria-describedby={FINALIZE_HINT_ID} disabled={busy} onClick={onFinalize}>
            Festschreiben
          </button>
          <MoreActionsMenu items={entwurfMenue(editor, onCopy)} />
        </div>
      </div>

      {blocking && (
        <div className="banner" role="status">
          <Icon name="alert" />
          <span>
            {vorFestschreibenText(currentSellerIssues, weitere)}{" "}
            {currentSellerIssues.length > 0 && (
              <Link to="/einstellungen" search={{ bereich: "firma" }}>
                Firmendaten ergänzen
              </Link>
            )}
          </span>
        </div>
      )}
      {letterIssues.length > 0 && (
        <div className="banner" role="status" id="letter-issues">
          <Icon name="alert" />
          <span>
            Pflichtangaben für Geschäftsbriefe unvollständig (§ 35a GmbHG): {letterIssues.join(", ")}. Festschreiben geht trotzdem, der Fuß nennt dann nur, was
            eingetragen ist.{" "}
            <Link to="/einstellungen" search={{ bereich: "firma" }} hash="company-register">
              Firmendaten ergänzen
            </Link>
          </span>
        </div>
      )}
      <NoticeBanner notice={notice} />
      {replaces && <InvoiceReplacementNotice reference={replaces} />}
    </>
  );
}
