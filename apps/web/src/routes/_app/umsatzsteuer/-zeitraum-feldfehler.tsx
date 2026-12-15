import { parseEuro } from "@haben/core";
import type { FieldKey } from "./-zeitraum-kennzahlen.tsx";

/** Fehler je Feld nach dem ersten Speichern (useSubmitCheck) */
type MitFehlern = { fehler: (field: FieldKey) => string | undefined };

/**
 * Die Eingaben der Tabelle stehen ohne `Field` (DESIGN.md, Gesperrte Knöpfe): Bei einem Fehler tragen sie selbst
 * `aria-invalid` und zeigen per `aria-describedby` auf die Meldung, die als letztes Kind der Zeile ab der zweiten Spalte
 * steht (#1270). Die Meldung steht vor dem Hinweis: Der Browser setzt die Beschreibung in der Reihenfolge der IDs zusammen
 * (AccName 1.1, 4.3, Schritt 2B), und der Hinweis unter der Tabelle ist lang (#3157)
 */
export function kzFeld(eingabe: MitFehlern, field: FieldKey, id: string, hint?: string) {
  const fehler = eingabe.fehler(field);
  return { "aria-invalid": fehler ? true : undefined, "aria-describedby": [fehler ? `${id}-fehler` : null, hint].filter(Boolean).join(" ") || undefined };
}

/** Ein nicht lesbarer Betrag zählt in `shown` als 0: Die Zeile bleibt, damit das Feld samt Meldung zu sehen ist (#1270) */
export function kzOffen(eingabe: { editable: boolean; values: Record<FieldKey, string> }, field: FieldKey) {
  return eingabe.editable && parseEuro(eingabe.values[field]) === null;
}

export function KzFehler({ eingabe, field, id }: { eingabe: MitFehlern; field: FieldKey; id: string }) {
  const fehler = eingabe.fehler(field);
  if (!fehler) return null;
  return (
    <span id={`${id}-fehler`} className="field-error" style={{ gridColumn: "2 / -1" }}>
      {fehler}
    </span>
  );
}
