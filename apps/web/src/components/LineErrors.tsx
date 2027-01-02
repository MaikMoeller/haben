import { formatEuro, formatQuantityWithUnit } from "@haben/core";
import { Link } from "@tanstack/react-router";
import { formatDate } from "../lib/format.ts";
import type { LineState } from "../lib/editor-lines.ts";
import type { RabattHinweis } from "../lib/serien-artikel.ts";
import type { InvoiceEditorModel } from "./use-invoice-editor.ts";

// Hinweis unter einer Position zu 0,00 € im Rechnungseditor und in der wiederkehrenden Rechnung (#2430)

/** Id des Hinweises unter einer Position zu 0,00 €; der Einzelpreis verweist per `hinweisId` darauf */
export const zeroHintId = (key: number) => `pos-null-${key}`;

/** Ziel von aria-describedby am Einzelpreis, solange die Vorlage einen Rabatt je Kunde nicht abzieht (#3826) */
export const discountHintId = (key: number) => `pos-rabatt-${key}`;

/** Hinweis unter einer Position der wiederkehrenden Rechnung: Sie hat kein Feld für den Rabatt je Kunde (`rabattNichtUebernommen`) */
export function DiscountHint({ lineKey, rabatt, einzelpreis }: { lineKey: number } & RabattHinweis) {
  return (
    <p id={discountHintId(lineKey)} className="line-note small muted">
      {`Für diesen Kunden gilt am Artikel ein Rabatt von ${rabatt}. Wiederkehrende Rechnungen ziehen ihn nicht ab: Soll er gelten, trag ${formatEuro(einzelpreis)} als Einzelpreis ein.`}
    </p>
  );
}

/** Hinweis unter einer Position zu 0,00 € (#2430, `nullPosition`), gestaltet wie die Hinweise unter einer Position */
export function ZeroHint({ lineKey }: { lineKey: number }) {
  return (
    <p id={zeroHintId(lineKey)} className="line-note small muted">
      Position zu 0,00 €: So steht sie auf dem Beleg. Fehlt der Preis, trag ihn ein.
    </p>
  );
}

/** Lieferschein, den die Position abrechnet (#3546); der Text steht so auch auf dem Blatt, ohne ihn in die Beschreibung zu tippen */
export function DeliveryNoteHint({ editor, line }: { editor: InvoiceEditorModel; line: LineState }) {
  const ref = line.deliveryNoteId ? editor.deliveryNoteRefs.find((note) => note.id === line.deliveryNoteId) : undefined;
  if (!ref) return null;
  return (
    <p className="line-note small muted">
      Aus{" "}
      <Link to="/lieferscheine/$id" params={{ id: ref.id }}>
        Lieferschein {ref.number}
      </Link>
      , geliefert am {formatDate(ref.deliveryDate)}. Nummer und Lieferdatum stehen auf der Rechnung unter der Position.
    </p>
  );
}

/** Id des Hinweises zur Auftragsbestätigung; die Menge verweist darauf */
export const confirmationHintId = (key: number) => `pos-bestaetigt-${key}`;

/** Berechnet und bestätigt, wenn die Position zusammen mit den übrigen Belegen über die Auftragsbestätigung geht (#3845) */
export function confirmationOverrun(editor: InvoiceEditorModel, line: LineState) {
  const frame = editor.confirmationFrame.find((f) => f.position === line.confirmationPosition);
  if (!frame) return null;
  const billed = editor.lines.reduce((sum, l, i) => (l.confirmationPosition === frame.position ? sum + editor.parsed[i]!.quantity : sum), frame.others);
  return billed > frame.confirmed ? { billed, confirmed: frame.confirmed, unit: frame.unit, cancelled: frame.cancelled } : null;
}

export function ConfirmationHint({
  lineKey,
  billed,
  confirmed,
  unit,
  cancelled = false,
}: {
  lineKey: number;
  billed: number;
  confirmed: number;
  unit: string;
  cancelled?: boolean;
}) {
  return (
    <p id={confirmationHintId(lineKey)} className="line-note small muted">
      {`Mit den übrigen Rechnungen und Entwürfen wären ${formatQuantityWithUnit(billed, unit)} berechnet (${cancelled ? "nach dem Storno gilt noch" : "bestätigt"}: ${formatQuantityWithUnit(confirmed, unit)}).`}
    </p>
  );
}
