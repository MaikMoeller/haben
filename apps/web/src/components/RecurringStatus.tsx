import { formatDate } from "../lib/format.ts";
import { Status, Badge } from "./Status.tsx";

const FEHLER = (
  <Status tone="danger" emphasis="urgent" inline>
    Fehler
  </Status>
);

/** Zustand einer wiederkehrenden Rechnung, in ihrer Liste und in der Schnellsuche: „inaktiv“ als Merkmal, ein Fehler dringend */
export function RecurringInvoiceStatus({ active, lastError }: { active: boolean; lastError: string | null }) {
  return (
    <span className="status-gruppe">
      {!active && <Badge>inaktiv</Badge>}
      {lastError && FEHLER}
    </span>
  );
}

const DAUERBELEG_MERKMAL = { aktiv: null, pausiert: "pausiert", beendet: "beendet" } as const;

/** Zustand eines Dauerbelegs, in seiner Liste und in der Schnellsuche: pausiert oder beendet als Merkmal, ein Fehler dringend */
export function RecurringDocumentStatus({ status, lastError }: { status: keyof typeof DAUERBELEG_MERKMAL; lastError: string | null }) {
  const merkmal = DAUERBELEG_MERKMAL[status];
  return (
    <span className="status-gruppe">
      {merkmal && <Badge>{merkmal}</Badge>}
      {lastError && FEHLER}
    </span>
  );
}

/**
 * Zustand eines Dauerbelegs im Seitenkopf neben dem Titel (DESIGN.md, Seitenkopf): Aktiv mit dem nächsten Termin, Pausiert
 * und Beendet ruhig. Die Liste zeigt dagegen nur Abweichungen als Merkmal (RecurringDocumentStatus)
 */
export function DauerbelegStatus({ status, nextDate, lastError }: { status: keyof typeof DAUERBELEG_MERKMAL; nextDate: string; lastError: string | null }) {
  return (
    <span className="status-gruppe">
      {status === "aktiv" ? (
        <Status tone="ok" detail={`nächster ${formatDate(nextDate)}`}>
          Aktiv
        </Status>
      ) : (
        <Status>{status === "pausiert" ? "Pausiert" : "Beendet"}</Status>
      )}
      {lastError && FEHLER}
    </span>
  );
}
