import { formatQuantity, formatQuantityWithUnit, LINE_DETAIL_MAX, overDeliveries } from "@haben/core";
import { useState } from "react";
import { Field } from "../../../components/Field.tsx";
import { FormattedText } from "../../../components/FormattedText.tsx";
import { FormattedTextarea } from "../../../components/FormattedTextarea.tsx";
import { Icon } from "../../../components/Icon.tsx";
import { EINZEILIG_AB, usePositionenBreite } from "../../../components/InvoiceEditorLines.tsx";
import { AddDescription } from "../../../components/LineDescription.tsx";
import { LineHeader } from "../../../components/LineHeader.tsx";
import type { getDeliveryNoteDetail } from "../../../server/functions/delivery-notes.ts";

/* Mengen je Position des Lieferscheinentwurfs (#2479) mit „Beschreibung ergänzen“ (#2433) und dem Hinweis bei Übermenge */

export type Line = Awaited<ReturnType<typeof getDeliveryNoteDetail>>["lines"][number];

/**
 * Positionen der Auftragsbestätigung als Zeilen wie im Editor (DESIGN.md › Beleg-Editoren), aber fest: Bezeichnung, Einheit und
 * Reihenfolge kommen aus der Bestätigung, damit „geliefert“ je Position aufgeht. Zu ändern sind nur die Menge dieser Lieferung
 * und die Ergänzung der Beschreibung; deshalb ohne Griff und Menü.
 */
export function ConfirmedLines({
  lines,
  mengen,
  setMengen,
  zusatz,
  setZusatz,
  error: fehlerAn,
  zusatzError,
}: {
  lines: Line[];
  mengen: string[];
  setMengen: (mengen: string[]) => void;
  /** Ergänzung der Beschreibung je Position, etwa Seriennummern */
  zusatz: string[];
  setZusatz: (zusatz: string[]) => void;
  error: (index: number) => string | undefined;
  zusatzError: (index: number) => string | undefined;
}) {
  const frame = usePositionenBreite(EINZEILIG_AB);
  return (
    <div className="positionen-beleg-rahmen positionen-bestaetigt" ref={frame.ref} data-breite={frame.step} role="list" aria-label="Mengen je Position">
      {lines.map((line, i) => (
        <div key={line.position} className="line-row" role="listitem">
          <LineHeader griff={null} nummer={String(line.position)} pos />
          <div className="line-main line-cell">
            <span className="line-cell-label">Bezeichnung</span>
            <span className="line-fest-name">{line.description}</span>
            {line.baseDetail && (
              // Formatiert wie im Beleg (rechnungen-texte.md, Formatierung)
              <div className="line-fest-detail">
                <FormattedText text={line.baseDetail} />
              </div>
            )}
          </div>
          <div className="line-zahlen-lieferung">
            <FixedValue label="Bestellt" quantity={line.ordered!} unit={line.unit} />
            <FixedValue label="Geliefert" quantity={line.delivered!} unit={line.unit} />
            <Field className="line-cell" label="Diese Lieferung" error={fehlerAn(i)}>
              {(control) => (
                // Einheit fest aus der Bestätigung, als Text neben dem Feld; der zugängliche Name nennt sie
                <span className="feld-mit-einheit">
                  <input
                    {...control}
                    className="num"
                    inputMode="decimal"
                    aria-label={`Diese Lieferung Position ${line.position} in ${line.unit}`}
                    value={mengen[i]}
                    onChange={(e) => setMengen(mengen.map((m, j) => (j === i ? e.target.value : m)))}
                  />
                  <span aria-hidden="true">{line.unit}</span>
                </span>
              )}
            </Field>
          </div>
          <div className="line-unter-name">
            <AddedDetail
              line={line}
              value={zusatz[i] ?? ""}
              onChange={(value) => setZusatz(zusatz.map((z, j) => (j === i ? value : z)))}
              error={zusatzError(i)}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Eine Menge aus der Bestätigung oder den festgeschriebenen Lieferscheinen, mit Namen wie die Felder daneben. Zahl und
 * Einheit getrennt, damit eine lange Einheit („Kilogramm“) in der schmalen Spalte unter die Zahl bricht, statt in die
 * Spalte daneben zu laufen
 */
function FixedValue({ label, quantity, unit }: { label: string; quantity: number; unit: string }) {
  return (
    <div className="line-cell line-fest-wert">
      <span className="line-cell-label">{label}</span>
      <span className="line-fest-zahl">
        <span>{formatQuantity(quantity)}</span> <span>{unit}</span>
      </span>
    </div>
  );
}

/** Höchstlänge der Ergänzung: Beschreibung der Position, Zeilenumbruch und Ergänzung zusammen höchstens LINE_DETAIL_MAX (#2433) */
const zusatzMax = (line: Line) => LINE_DETAIL_MAX - (line.baseDetail ? line.baseDetail.length + 1 : 0);

export function zusatzFehler(line: Line, value: string): string | null {
  return value.trim().length > zusatzMax(line) ? `Mit der Beschreibung aus der Auftragsbestätigung höchstens ${zusatzMax(line)} Zeichen.` : null;
}

/**
 * Beschreibung ergänzen wie im Rechnungseditor (#2433, `LineDescription`): etwa Seriennummern, in einer neuen Zeile unter der
 * Beschreibung aus der Bestätigung, die fest bleibt. Leer erst auf Klick, damit acht Positionen nicht acht leere Felder bedeuten.
 */
function AddedDetail({ line, value, onChange, error }: { line: Line; value: string; onChange: (value: string) => void; error: string | undefined }) {
  const [open, setOpen] = useState(value !== "");
  if (!open && !error)
    return (
      <div className="line-add">
        <AddDescription nummer={String(line.position)} onClick={() => setOpen(true)} />
      </div>
    );
  return (
    <Field
      label={`Beschreibung zu Position ${line.position} (optional)`}
      hint={line.baseDetail ? "Steht in einer neuen Zeile unter der Beschreibung aus der Auftragsbestätigung." : undefined}
      error={error}
    >
      {(control) => (
        <FormattedTextarea
          {...control}
          className="line-detail"
          autoFocus={value === ""}
          rows={Math.min(6, Math.max(2, value.split("\n").length))}
          placeholder="etwa Seriennummern, Charge"
          value={value}
          maxLength={zusatzMax(line)}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

/** Positionen, die mehr liefern als offen ist, mit ihrer Restmenge */
export function mehrAlsOffen(lines: Line[], mengen: (number | null)[]) {
  return overDeliveries(lines.map((line, i) => ({ ...line, ordered: line.ordered!, delivered: line.delivered!, quantity: mengen[i] ?? 0 }))).map((m) => ({
    ...m,
    unit: lines.find((line) => line.position === m.position)!.unit,
  }));
}

/**
 * Hinweis, keine Sperre (#1572): mehr als offen geht, etwa ein Ersatzteil mehr. Die Live-Region steht immer da, damit
 * Screenreader den Hinweis ansagen, sobald er erscheint (WCAG 4.1.3).
 */
export function MehrAlsOffen({ lines, mengen }: { lines: Line[]; mengen: (number | null)[] }) {
  const mehr = mehrAlsOffen(lines, mengen);
  return (
    <div role="status">
      {mehr.length > 0 && (
        <div className="banner banner-info">
          <Icon name="info" />
          <div>
            Mehr als offen, Festschreiben geht trotzdem:
            <ul className="banner-list">
              {mehr.map((m) => (
                <li key={m.position}>
                  Position {m.position} liefert {formatQuantityWithUnit(m.quantity, m.unit)}, offen sind {formatQuantityWithUnit(m.remainder, m.unit)}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
