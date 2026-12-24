import { NOTIZ_MAX_ZEICHEN } from "@haben/core";
import { useEffect, useRef, useState } from "react";
import { Field } from "../../components/Field.tsx";

/** Notiz einer Direktbuchung unter „Zugeordnet“ (#2438): lesen, ergänzen, ändern; aufgehoben nur noch lesen */
export function DirektNotiz({
  note,
  aenderbar,
  busy,
  onSave,
}: {
  note: string | null;
  aenderbar: boolean;
  busy: boolean;
  /** true, wenn gespeichert ist */
  onSave: (note: string) => Promise<boolean>;
}) {
  // „geschlossen“ nach dem Bearbeiten: Der Knopf, der das Feld geöffnet hat, bekommt den Fokus zurück
  const [stand, setStand] = useState<"zu" | "offen" | "geschlossen">("zu");
  const [entwurf, setEntwurf] = useState("");
  const knopf = useRef<HTMLButtonElement>(null);
  // Erst wenn der Knopf wieder bedienbar ist: Nach dem Speichern bleibt das Panel gesperrt, bis die neuen Details da sind
  useEffect(() => {
    if (stand !== "geschlossen" || busy) return;
    knopf.current?.focus();
    setStand("zu");
  }, [stand, busy]);
  if (!note && !aenderbar) return null;
  return (
    <div className="stack" style={{ gap: 4, alignItems: "flex-start", flexBasis: "100%", minWidth: 0 }}>
      {stand !== "offen" && note && (
        <span className="small" style={{ overflowWrap: "anywhere" }}>
          Notiz: {note}
        </span>
      )}
      {stand !== "offen" && aenderbar && (
        <button
          type="button"
          className="btn btn-sm"
          ref={knopf}
          disabled={busy}
          onClick={() => {
            setEntwurf(note ?? "");
            setStand("offen");
          }}
        >
          {note ? "Notiz ändern" : "Notiz hinzufügen"}
        </button>
      )}
      {stand === "offen" && (
        <form
          className="stack"
          style={{ gap: 8, alignSelf: "stretch" }}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void onSave(entwurf.trim()).then((gespeichert) => gespeichert && setStand("geschlossen"));
          }}
        >
          <Field label="Notiz">
            {(control) => <input {...control} maxLength={NOTIZ_MAX_ZEICHEN} value={entwurf} onChange={(e) => setEntwurf(e.target.value)} autoFocus />}
          </Field>
          <div className="actions">
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setStand("geschlossen")}>
              Abbrechen
            </button>
            <button type="submit" className="btn btn-sm" disabled={busy}>
              Notiz speichern
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
