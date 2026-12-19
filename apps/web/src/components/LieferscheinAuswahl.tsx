import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { searchOptions } from "../lib/combobox.ts";
import { nachPruefung } from "../lib/felder-pruefen.ts";
import { errorMessage, formatDate } from "../lib/format.ts";
import { getInvoiceDeliveryNotes } from "../server/functions/invoice-attachments.ts";
import type { InvoiceDeliveryNote } from "../server/modules/rechnungen/index.ts";
import { Combobox } from "./Combobox.tsx";
import { Field } from "./Field.tsx";
import { FormDialog } from "./FormDialog.tsx";

type Laden = { status: "laedt" } | { status: "ungespeichert" } | { status: "fehler"; text: string } | { status: "da"; notes: InvoiceDeliveryNote[] };

const suchfelder = (note: InvoiceDeliveryNote) => [note.number, note.reference, formatDate(note.deliveryDate)];

/**
 * Dialog „Lieferschein anhängen“ im Rechnungsentwurf: die festgeschriebenen Lieferscheine des Kunden in einer Combobox, in
 * der sich suchen lässt, weil die Liste wächst (DESIGN.md, Auswahl im Dialog). Die Wahl hängt direkt an; ein „Weiter“
 * hätte nichts mehr zu bestätigen. Geladen wird erst beim Öffnen, für den Kunden, der gerade im Formular steht.
 */
export function LieferscheinAuswahl({
  contactId,
  kundeGespeichert,
  onPick,
  onClose,
}: {
  contactId: string;
  kundeGespeichert: boolean;
  onPick: (note: InvoiceDeliveryNote) => void;
  onClose: () => void;
}) {
  const laden = useServerFn(getInvoiceDeliveryNotes);
  const [stand, setStand] = useState<Laden>(kundeGespeichert ? { status: "laedt" } : { status: "ungespeichert" });
  const [suche, setSuche] = useState("");

  useEffect(() => {
    if (!kundeGespeichert) return;
    const abgebrochen = new AbortController();
    laden({ data: { contactId } }).then(
      (notes) => abgebrochen.signal.aborted || setStand({ status: "da", notes }),
      (error) => abgebrochen.signal.aborted || setStand({ status: "fehler", text: errorMessage(error) }),
    );
    return () => abgebrochen.abort();
  }, [laden, contactId, kundeGespeichert]);

  return (
    <FormDialog open title="Lieferschein anhängen" onClose={onClose}>
      <form noValidate onSubmit={nachPruefung((event) => event.preventDefault())}>
        {stand.status === "laedt" && (
          <p className="small muted" role="status">
            Lieferscheine werden geladen …
          </p>
        )}
        {stand.status === "ungespeichert" && (
          <p className="small muted">Du hast den Kunden gewechselt. Speichere den Entwurf, dann zeigt Haben die Lieferscheine des neuen Kunden.</p>
        )}
        {stand.status === "fehler" && <p className="banner banner-danger">{stand.text}</p>}
        {stand.status === "da" && stand.notes.length === 0 && (
          <p className="small muted">Dieser Kunde hat keinen festgeschriebenen Lieferschein, der weder storniert noch ersetzt ist.</p>
        )}
        {stand.status === "da" && stand.notes.length > 0 && (
          <Field label="Lieferschein" hint="Festgeschriebene Lieferscheine dieses Kunden, die neuesten zuerst. Haben hängt ihr gespeichertes PDF an.">
            {(control) => (
              <Combobox
                {...control}
                value={suche}
                onInput={setSuche}
                search={() => searchOptions(stand.notes, suche, suchfelder)}
                describe={(note) => ({
                  key: note.id,
                  label: note.number,
                  description: `Lieferdatum ${formatDate(note.deliveryDate)}${note.reference ? ` · zu ${note.reference}` : ""}`,
                })}
                onPick={(note) => {
                  onClose();
                  onPick(note);
                }}
                placeholder="Nummer suchen"
                noHits="Kein Lieferschein passt."
              />
            )}
          </Field>
        )}
        <div className="actions">
          <button type="button" className="btn" onClick={onClose}>
            Abbrechen
          </button>
        </div>
      </form>
    </FormDialog>
  );
}
