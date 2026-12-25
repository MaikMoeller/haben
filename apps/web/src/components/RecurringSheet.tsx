import { formatDate } from "../lib/format.ts";
import { renderRecurringPreview } from "../server/functions/recurring.ts";
import { LastCompleteSheet } from "./LastCompleteSheet.tsx";
import type { RecurringValues } from "./RecurringForm.tsx";
import type { ParsedLine } from "./RecurringLines.tsx";
import { recurringPreviewInput } from "./recurring-preview-input.ts";

/** Blatt der nächsten Rechnung aus der Vorlage (#3829). `werte` ist null, solange daraus keine nächste Rechnung entsteht */
export function RecurringSheet({
  werte,
  parsed,
  beendetAm,
}: {
  werte: RecurringValues | null;
  parsed: readonly ParsedLine[];
  /** „Letzte Rechnung bis“, wenn danach keine Rechnung mehr entsteht; dann steht das hier statt eines Blatts */
  beendetAm: string | null;
}) {
  if (beendetAm) {
    return (
      <p className="muted" role="status" style={{ margin: 0 }}>
        Nach dem {formatDate(beendetAm)} entsteht keine Rechnung mehr.
      </p>
    );
  }
  return (
    <LastCompleteSheet
      label="Vorschau der nächsten Rechnung"
      render={renderRecurringPreview}
      input={werte && recurringPreviewInput(werte, parsed)}
      missing="Das Blatt erscheint, sobald Termine, Intervall und Zahlungsziel stimmen."
    />
  );
}
