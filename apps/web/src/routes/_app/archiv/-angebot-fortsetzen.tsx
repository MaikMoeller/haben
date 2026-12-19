import { formatEuro } from "@haben/core";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog.tsx";
import { Field } from "../../../components/Field.tsx";
import { FieldGroup } from "../../../components/FieldGroup.tsx";
import { errorMessage, formatDateTime } from "../../../lib/format.ts";
import { confirmImportedQuote, copyImportedQuote, decideImportedQuote } from "../../../server/functions/archive-quotes.ts";
import type { getOrderDocument } from "../../../server/functions/archive.ts";

type Work = NonNullable<Awaited<ReturnType<typeof getOrderDocument>>["quoteWork"]>;
type Action = "accepted" | "declined" | "confirmation";

const LABELS: Record<Action, string> = {
  accepted: "Als angenommen markieren",
  declined: "Als abgelehnt markieren",
  confirmation: "Auftragsbestätigung festschreiben",
};

export function ArchivAngebotAktionen({ id, work }: { id: string; work: Work }) {
  const router = useRouter();
  const navigate = useNavigate();
  const [action, setAction] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<number[]>([]);
  const [contact, setContact] = useState(work.contactId ?? "");

  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  function apply(next: Action) {
    void run(async () => {
      if (next === "confirmation") {
        const row = await confirmImportedQuote({ data: { id, selected, contactId: contact || null } });
        await navigate({ to: "/auftragsbestaetigungen/$id", params: { id: row.id } });
      } else {
        await decideImportedQuote({ data: { id, decision: next } });
        await router.invalidate();
      }
    });
  }

  return (
    <section className="card stack" aria-label="Angebot weiterbearbeiten">
      <div role="status">
        {work.decision && (
          <p>
            In Haben {work.decision === "accepted" ? "angenommen" : "abgelehnt"}
            {work.decidedAt ? ` am ${formatDateTime(work.decidedAt)}` : ""}.
          </p>
        )}
      </div>
      <div className="actions">
        {work.canDecide && (
          <>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setAction("accepted")}>
              Annehmen
            </button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setAction("declined")}>
              Ablehnen
            </button>
          </>
        )}
        {work.confirmation ? (
          <Link className="btn btn-primary" to="/auftragsbestaetigungen/$id" params={{ id: work.confirmation.id }}>
            Auftragsbestätigung {work.confirmation.number}
          </Link>
        ) : (
          work.canConfirm && (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => setAction("confirmation")}>
              Auftragsbestätigung erstellen
            </button>
          )
        )}
        {work.draftId ? (
          <Link className="btn btn-secondary" to="/angebote/$id" params={{ id: work.draftId }}>
            Übernommenes Angebot öffnen
          </Link>
        ) : !work.confirmation ? (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const draftId = await copyImportedQuote({ data: id });
                await navigate({ to: "/angebote/$id", params: { id: draftId } });
              })
            }
          >
            Als Entwurf übernehmen
          </button>
        ) : null}
      </div>
      {work.invoice && <p className="muted small">Im Import ist bereits eine Rechnung zu diesem Angebot verknüpft.</p>}
      {!work.linesUsable && !work.draftId && !work.confirmation && (
        <p className="muted small">Die Positionen sind nicht eindeutig übernehmbar. Der neue Entwurf wird ohne sie angelegt.</p>
      )}
      {error && (
        <p role="alert" className="banner banner-danger">
          {error}
        </p>
      )}
      {action && (
        <ConfirmDialog
          open
          title={`${LABELS[action]}?`}
          confirmLabel={LABELS[action]}
          onClose={() => setAction(null)}
          onConfirm={() => apply(action)}
          gesperrt={action === "confirmation" && !contact}
        >
          {action === "confirmation" ? (
            <>
              <p>
                Damit bestätigst du den Auftrag zu diesem Angebot. Die Auftragsbestätigung wird festgeschrieben. Den Rechnungsentwurf kannst du anschließend
                daraus erstellen.
              </p>
              {!work.contactId && (
                <Field label="Kunde">
                  {(control) => (
                    <select {...control} value={contact} onChange={(event) => setContact(event.target.value)}>
                      <option value="">Kunde auswählen</option>
                      {work.contacts.map((customer) => (
                        <option key={customer.id} value={customer.id}>
                          {customer.name}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
              )}
              {work.options.length > 0 && (
                <FieldGroup label="Beauftragte optionale Positionen">
                  <div className="kaestchen-liste">
                    {work.options.map((line) => (
                      <label key={line.position} className="checkbox">
                        <input
                          type="checkbox"
                          checked={selected.includes(line.position)}
                          onChange={(event) => setSelected(event.target.checked ? [...selected, line.position] : selected.filter((n) => n !== line.position))}
                        />{" "}
                        {line.description} · {formatEuro(line.gross)}
                      </label>
                    ))}
                  </div>
                </FieldGroup>
              )}
            </>
          ) : (
            <p>Die Antwort wird in Haben erfasst. Das Original-PDF und der importierte Status bleiben erhalten.</p>
          )}
        </ConfirmDialog>
      )}
    </section>
  );
}
