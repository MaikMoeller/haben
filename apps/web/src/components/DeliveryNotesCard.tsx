import { type Belegart, belegartWorte } from "@haben/core";
import { Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { formatDate } from "../lib/format.ts";
import { useAction } from "../lib/use-action.ts";
import { newDeliveryNote, newInvoiceDeliveryNote } from "../server/functions/delivery-notes.ts";
import type { Aufklappen } from "./firma/EinklappAbschnitt.tsx";
import { KarteOderAbschnitt } from "./KarteOderAbschnitt.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { BillingStatus } from "./QuoteStatus.tsx";

interface Note {
  id: string;
  number: string | null;
  issueDate: string;
  status: "draft" | "final";
  /** Storno oder Ersatz (#2711): Datum des Stornos bzw. Nummer des neueren Lieferscheins */
  cancelled: string | null;
  replacedBy: string | null;
  /** Nur beim Korrekturentwurf: der Lieferschein, den er beim Festschreiben ersetzt */
  replacesId: string | null;
  replacesNumber: string | null;
}

/** Woraus ein neuer Lieferschein entsteht: Auftragsbestätigung (#2479) oder festgeschriebene Rechnung (#2995) */
type Quelle = { confirmationId: string } | { invoiceId: string; art?: Belegart };

const LEER = {
  cancelled: "Kein Lieferschein. Die Auftragsbestätigung ist storniert.",
  confirmation: "Noch kein Lieferschein. Ein neuer übernimmt die Positionen der Auftragsbestätigung mit der Menge, die noch offen ist.",
  quote: "Noch kein Lieferschein. Lieferscheine legst du an der Auftragsbestätigung an.",
};

/**
 * Lieferscheine zu einer Auftragsbestätigung (#2479) oder Rechnung (#2995): jeder mit eigener Nummer; aus der Bestätigung
 * schlägt ein neuer die offenen Mengen vor. Am Angebot ohne `quelle`: dort entstehen sie an der Bestätigung, die Karte
 * nennt nur, was es gibt. An der Rechnung ist sie mit `aufklappen` ein Abschnitt im `Accordion`.
 */
export function DeliveryNotesCard({
  notes,
  quelle,
  canCreate = false,
  storniert = false,
  aufklappen,
}: {
  notes: Note[];
  quelle?: Quelle;
  canCreate?: boolean;
  /** Die Auftragsbestätigung ist storniert (#4707), neue gibt es nicht mehr */
  storniert?: boolean;
  aufklappen?: Aufklappen;
}) {
  const navigate = useNavigate();
  const ausBestaetigung = useServerFn(newDeliveryNote);
  const ausRechnung = useServerFn(newInvoiceDeliveryNote);
  const { busy, notice, run } = useAction();
  const onCreate = (q: Quelle) =>
    run(async () => {
      const draft = "invoiceId" in q ? await ausRechnung({ data: q.invoiceId }) : await ausBestaetigung({ data: q.confirmationId });
      await navigate({ to: "/lieferscheine/$id", params: { id: draft.id } });
    });
  return (
    <KarteOderAbschnitt id="delivery-notes-heading" titel="Lieferscheine" kurz={notes.length ? `${notes.length} erfasst` : ""} aufklappen={aufklappen}>
      <NoticeBanner notice={notice} />
      {notes.length === 0 ? (
        <p className="small muted" style={{ margin: 0 }}>
          {!quelle
            ? LEER.quote
            : "invoiceId" in quelle
              ? `Noch kein Lieferschein. Ein neuer übernimmt die Positionen der ${belegartWorte(quelle.art).wort} ohne Preise.`
              : storniert
                ? LEER.cancelled
                : LEER.confirmation}
        </p>
      ) : (
        notes.map((note) => (
          <div key={note.id} className="history-row">
            <span style={{ minWidth: 0 }}>
              <Link to="/lieferscheine/$id" params={{ id: note.id }}>
                {note.number ? `Lieferschein ${note.number}` : note.replacesId ? "Lieferscheinkorrektur" : "Lieferschein ohne Nummer"}
              </Link>
              <span className="small muted" style={{ display: "block" }}>
                {formatDate(note.issueDate)}
                {note.cancelled && ` · storniert am ${formatDate(note.cancelled)}`}
                {note.replacedBy && ` · ersetzt durch ${note.replacedBy}`}
                {note.status === "draft" && note.replacesNumber && ` · Korrektur zu ${note.replacesNumber}`}
              </span>
            </span>
            <BillingStatus cancelled={note.cancelled !== null} replaced={note.replacedBy !== null} final={note.status === "final"} />
          </div>
        ))
      )}
      {quelle && canCreate && (
        <div className="actions">
          <button type="button" className="btn" onClick={() => void onCreate(quelle)} disabled={busy}>
            Lieferschein anlegen
          </button>
        </div>
      )}
    </KarteOderAbschnitt>
  );
}
