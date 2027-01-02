import { deliveryRemainder, formatCurrency } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useRef, useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog.tsx";
import { Field } from "../../../components/Field.tsx";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { meldungMitFokus } from "../../../lib/fokus-woanders.ts";
import { formatDate } from "../../../lib/format.ts";
import { useAction } from "../../../lib/use-action.ts";
import { cancelOrderConfirmationFn, type getOrderConfirmationDetail } from "../../../server/functions/order-confirmations.ts";

type Detail = Pick<Awaited<ReturnType<typeof getOrderConfirmationDetail>>, "confirmation" | "lines" | "cancelled" | "deliveryNotes">;

/**
 * Storno einer festgeschriebenen Auftragsbestätigung (#4707): ohne Lieferung der ganze Auftrag, sonst der offene Rest. Ist alles
 * geliefert, fehlt die Karte; sperrt ein Lieferscheinentwurf, steht der Grund statt des Knopfs (DESIGN.md, Gesperrte Knöpfe).
 */
export function BestaetigungStornieren({ data: { confirmation, lines, cancelled, deliveryNotes } }: { data: Detail }) {
  const router = useRouter();
  const cancel = useServerFn(cancelOrderConfirmationFn);
  const { busy, notice, setNotice, run } = useAction();
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const card = useRef<HTMLElement>(null);
  const partial = lines.some((line) => line.delivered > 0);
  if (cancelled) {
    return (
      <section ref={card} className="card" aria-labelledby="cancel-heading">
        <h2 id="cancel-heading">Storno</h2>
        <NoticeBanner notice={notice} />
        <p style={{ margin: 0, overflowWrap: "anywhere" }}>
          Storniert am {formatDate(cancelled.date)}.{cancelled.reason && ` Grund: ${cancelled.reason}`}
        </p>
        <p className="small muted" style={{ margin: 0 }}>
          Neue Lieferscheine gibt es dazu nicht mehr, berechnen lässt sich nur noch Geliefertes.
        </p>
      </section>
    );
  }
  if (lines.every((line) => deliveryRemainder(line.confirmed, line.delivered) === 0)) return null;
  const label = partial ? "Rest stornieren" : "Stornieren";
  const draft = deliveryNotes.some((note) => note.status === "draft" && note.replacesId === null);
  const onCancel = async () => {
    const done = await run(async () => {
      setConfirming(false);
      await cancel({ data: { id: confirmation.id, reason } });
      await router.invalidate();
    });
    // Der Knopf ist danach weg: Der Fokus geht auf die Meldung
    if (done) setNotice(meldungMitFokus(partial ? "Der offene Rest ist storniert." : "Die Auftragsbestätigung ist storniert.", card.current));
  };
  return (
    <section ref={card} className="card" aria-labelledby="cancel-heading">
      <h2 id="cancel-heading">Stornieren</h2>
      <NoticeBanner notice={notice} />
      <ConfirmDialog
        open={confirming}
        title={partial ? "Rest der Auftragsbestätigung stornieren?" : "Auftragsbestätigung stornieren?"}
        confirmLabel={label}
        danger
        facts={[
          { label: "Nummer", value: confirmation.number },
          { label: "Kunde", value: confirmation.customer },
          { label: partial ? "Auftrag brutto" : "Brutto", value: formatCurrency(confirmation.gross, confirmation.currency) },
        ]}
        onConfirm={onCancel}
        onClose={() => setConfirming(false)}
      >
        <p>
          {partial ? "Alles noch nicht Gelieferte entfällt, bestehende Lieferscheine bleiben gültig." : "Der ganze Auftrag entfällt."} Das lässt sich nicht
          zurücknehmen.
        </p>
        <p>
          Danach lässt sich nur noch berechnen, was auf festgeschriebenen Lieferscheinen steht. Hast du etwas ohne Lieferschein geleistet, schreibe zuerst die
          Rechnung. Dem Kunden schickt Haben nichts.
        </p>
        <Field label="Grund (optional)">
          {(control) => (
            <input {...control} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="z. B. vom Kunden abbestellt" />
          )}
        </Field>
      </ConfirmDialog>
      {draft ? (
        <p className="small muted" style={{ margin: 0 }}>
          Zur Auftragsbestätigung gibt es einen Lieferscheinentwurf. Schreibe ihn fest oder lösche ihn, dann lässt sie sich stornieren.
        </p>
      ) : (
        <div className="actions">
          <div className="korrektur-aktion">
            <button type="button" className="btn btn-danger" onClick={() => setConfirming(true)} disabled={busy} aria-describedby="bestaetigung-storno-hinweis">
              {label}
            </button>
            <p id="bestaetigung-storno-hinweis" className="field-hint">
              {partial ? "Hebt auf, was noch nicht geliefert ist." : "Hebt den ganzen Auftrag auf."} Beleg und PDF bleiben unverändert.
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
