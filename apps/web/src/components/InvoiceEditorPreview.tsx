import { keepLayout } from "@haben/core";
import { renderDocumentPreview } from "../server/functions/invoices.ts";
import type { DocumentPreviewInput } from "../server/modules/rechnungen/index.ts";
import { type DesignDraft, FontPreviewNote, sheetRevision } from "./DesignPanel.tsx";
import { RenderedSheet } from "./RenderedSheet.tsx";

type EditorPreviewInput = Omit<DocumentPreviewInput, "lines" | "design"> & {
  lines: (DocumentPreviewInput["lines"][number] & { valid: boolean })[];
};

export function InvoiceEditorPreview({
  input,
  alreadyPaid,
  revision,
  design,
}: {
  input: EditorPreviewInput;
  alreadyPaid: boolean;
  revision: string | null;
  /** Ungespeicherte Gestaltung samt Probe aus der Spalte Gestaltung */
  design: DesignDraft;
}) {
  if (alreadyPaid && !input.paidPayment) {
    return (
      <p className="muted" role="status">
        Gib für die Vorschau an, wann und wie die Rechnung bezahlt wurde.
      </p>
    );
  }

  const quote = input.kind === "angebot";
  // Wie beim Speichern: unvollständige Positionen fallen weg, ihre Gliederung geht an die Nachbarn (#2084)
  const lines = keepLayout(input.lines, (line) => line.valid, input.groupedNumbering ?? false).map(
    ({
      description,
      detail,
      itemNumber,
      quantity,
      unit,
      unitPrice,
      taxRate,
      discount,
      kind,
      recurring,
      deductionOf,
      deliveryNoteId,
      arbeitskosten,
      arbeitsanteil,
      heading,
      textAfter,
      subtotalAfter,
      hidePrice,
      kaution,
      imageSha256,
      hideImage,
    }) => ({
      description,
      detail: detail ?? "",
      itemNumber: itemNumber ?? "",
      quantity,
      unit,
      unitPrice,
      taxRate,
      discount: discount ?? null,
      kind: quote ? (kind ?? null) : null,
      recurring: quote && Boolean(recurring),
      arbeitskosten: arbeitskosten ?? false,
      arbeitsanteil: arbeitsanteil ?? null,
      heading: heading ?? "",
      textAfter: textAfter ?? "",
      subtotalAfter: subtotalAfter ?? false,
      hidePrice: hidePrice ?? false,
      ...(quote && imageSha256 ? { imageSha256, hideImage } : {}),
      ...(deductionOf ? { deductionOf } : {}),
      ...(deliveryNoteId ? { deliveryNoteId } : {}),
      ...(kaution ? { kaution } : {}),
    }),
  );
  return (
    <RenderedSheet
      label={quote ? "Vorschau des Angebots" : "Vorschau der Rechnung"}
      render={renderDocumentPreview}
      revision={sheetRevision(revision, design)}
      input={{ ...input, lines, design: design.sheetInput }}
      note={<FontPreviewNote draft={design} />}
      previewing={design.preview !== null}
    />
  );
}
