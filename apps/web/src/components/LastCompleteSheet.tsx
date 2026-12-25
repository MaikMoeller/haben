import { useRef } from "react";
import type { SheetRenderer } from "../lib/use-rendered-sheet.ts";
import { RenderedSheet } from "./RenderedSheet.tsx";

/**
 * Blatt aus einem Formular, das zwischendurch unvollständig ist (Lieferschein #3119, Serie #3829). Fehlt etwas, bleibt das
 * zuletzt gesetzte Blatt stehen und sagt, dass es nicht mehr dem Formular entspricht; vor dem ersten Blatt steht nur, was fehlt
 */
export function LastCompleteSheet<I>({
  label,
  render,
  input,
  missing,
}: {
  label: string;
  render: SheetRenderer<I>;
  /** Stand des Formulars; null, solange er sich nicht setzen lässt */
  input: I | null;
  /** Was vor dem ersten Blatt statt seiner steht */
  missing: string;
}) {
  const last = useRef<I | null>(null);
  if (input !== null) last.current = input;
  if (last.current === null) {
    return (
      <p className="muted" style={{ margin: 0 }}>
        {missing}
      </p>
    );
  }
  const note = input === null && (
    <p className="small muted" role="status" style={{ margin: 0 }}>
      Das Blatt zeigt den letzten vollständigen Stand, bis die Angaben stimmen.
    </p>
  );
  return <RenderedSheet label={label} render={render} input={last.current} revision={null} note={note} />;
}
