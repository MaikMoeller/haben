import { useEffect, useRef } from "react";
import { Field } from "./Field.tsx";

/** Empfänger mit Quelle (#912) oder dem Hinweis, dass beim Kunden keine Adresse hinterlegt ist */
export function EmpfaengerFeld({
  to,
  onTo,
  quelle,
  vorbelegt,
  fokus,
  error,
}: {
  to: string;
  onTo: (to: string) => void;
  quelle: string;
  /** Der Entwurf hatte schon eine Adresse; sonst steht der Hinweis zum Nachtragen */
  vorbelegt: boolean;
  fokus: boolean;
  error: string | null | undefined;
}) {
  // Das Formular ersetzt den Knopf, der es geöffnet hat; ohne neues Ziel ginge der Fokus verloren (docs/barrierefreiheit.md)
  const feld = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (fokus) feld.current?.focus();
  }, [fokus]);
  return (
    <>
      <Field label="An" error={error}>
        {(control) => <input {...control} ref={feld} value={to} onChange={(e) => onTo(e.target.value)} placeholder="kunde@example.com" required />}
      </Field>
      {quelle && (
        <p className="small muted" style={{ margin: "-4px 0 0" }}>
          Empfänger {quelle}.
        </p>
      )}
      {!vorbelegt && (
        <p className="small muted" style={{ margin: "-4px 0 0" }}>
          Beim Kunden ist keine E-Mail-Adresse hinterlegt; im Kontakt eintragen, dann ist sie beim nächsten Mal vorbelegt.
        </p>
      )}
    </>
  );
}
