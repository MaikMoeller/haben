import { formatEuro } from "@haben/core";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { bestaetigung, type Erinnerung, erinnerungenText, wartendText } from "../lib/erinnerungen.ts";
import { formatDate } from "../lib/format.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";

/* Bausteine der Seite „Zahlungserinnerungen freigeben“ (#4064) */

/** Der Hinweis, warum sich nichts senden lässt; die gesperrten Knöpfe zeigen darauf */
export const OHNE_ZUGANG_ID = "erinnerungen-ohne-zugang";

interface Auswahl {
  liste: readonly (Erinnerung & { grund?: string })[];
  auswahl: readonly Erinnerung[];
  alle: () => void;
  umschalten: (id: string) => void;
}

/** Erinnerungen zur Auswahl mit Empfänger und offenem Betrag, nach einem gescheiterten Versand mit dem Grund darunter */
export function ErinnerungenTabelle({ auswahl: { liste, auswahl, alle, umschalten } }: { auswahl: Auswahl }) {
  const gewaehlt = new Set(auswahl.map((e) => e.id));
  return (
    <div className="table freigabe-tabelle">
      <div className="table-row head erinnerung-zeile">
        <input
          type="checkbox"
          className="row-check"
          aria-label="Alle auswählen"
          checked={gewaehlt.size === liste.length}
          ref={(el) => {
            if (el) el.indeterminate = gewaehlt.size > 0 && gewaehlt.size < liste.length;
          }}
          onChange={alle}
        />
        <div>Rechnung</div>
        <div>Empfänger</div>
        <div>Fällig</div>
        <div className="num">Offen</div>
      </div>
      {liste.map((e) => (
        <div key={e.id} className="table-row erinnerung-zeile">
          <input
            type="checkbox"
            className="row-check"
            aria-label={`${e.customer}, ${e.number} auswählen`}
            checked={gewaehlt.has(e.id)}
            onChange={() => umschalten(e.id)}
          />
          <div>
            <Link to="/rechnungen/$id" params={{ id: e.id }}>
              {e.customer}
            </Link>
            <span className="small muted mono" style={{ display: "block" }}>
              {e.number}
            </span>
          </div>
          <div className="small">{e.empfaenger}</div>
          <div className="small">
            <span className="erinnerung-faellig">fällig </span>
            {formatDate(e.dueDate)}
          </div>
          <div className="num">{formatEuro(e.open)}</div>
          {e.grund && <div className="small erinnerung-grund">{e.grund}</div>}
        </div>
      ))}
    </div>
  );
}

/** Knopf zum Senden mit Rückfrage; `children` nennt, was an diesen Erinnerungen besonders ist */
export function ErinnerungenSenden({
  erinnerungen,
  frist,
  gesperrt,
  primaer = false,
  onSenden,
  children,
}: {
  erinnerungen: readonly Erinnerung[];
  /** Zahlungsfrist in Tagen aus den Einstellungen; ohne geht die schon erstellte Erinnerung mit ihrer Frist erneut hinaus */
  frist?: number;
  /** Ohne E-Mail-Zugang */
  gesperrt: boolean;
  primaer?: boolean;
  onSenden: (erinnerungen: readonly Erinnerung[]) => void;
  children?: ReactNode;
}) {
  const [frage, setFrage] = useState(false);
  const text = `${erinnerungenText(erinnerungen.length)} ${frist === undefined ? "erneut senden" : "senden"}`;
  const eine = erinnerungen.length === 1;
  return (
    <>
      <div className="actions">
        <button
          type="button"
          className={primaer ? "btn btn-primary" : "btn"}
          disabled={gesperrt || erinnerungen.length === 0}
          aria-describedby={gesperrt ? OHNE_ZUGANG_ID : undefined}
          onClick={() => setFrage(true)}
        >
          {erinnerungen.length === 0 ? "Zahlungserinnerungen senden" : text}
        </button>
        {erinnerungen.length === 0 && <span className="small muted">Keine ausgewählt</span>}
      </div>
      <ConfirmDialog
        open={frage}
        title={`${text}?`}
        confirmLabel="Senden"
        facts={bestaetigung(erinnerungen, frist)}
        onConfirm={() => onSenden(erinnerungen)}
        onClose={() => setFrage(false)}
      >
        {children}
        <p>
          {eine ? "Sie geht" : "Jede geht"} als PDF mit der Vorlage der Zahlungserinnerung an {eine ? "diese Adresse" : "die Adresse aus der Liste"}, ohne
          Gebühr und Zinsen. Haben prüft {eine ? "die" : "jede"} Rechnung unmittelbar davor noch einmal.
        </p>
        <p>Eine gesendete E-Mail lässt sich nicht zurückholen.</p>
      </ConfirmDialog>
    </>
  );
}

/** Im Mahnwesen: der Weg zur Freigabe, sobald etwas ansteht */
export function ErinnerungenHinweis({ anzahl }: { anzahl: Parameters<typeof wartendText>[0] }) {
  const text = wartendText(anzahl);
  if (!text) return null;
  return (
    <div className={`banner ${anzahl.nichtGesendet > 0 ? "banner-warn" : "banner-info"}`}>
      <span>
        {text} <Link to="/rechnungen/mahnwesen/freigeben">Ansehen</Link>
      </span>
    </div>
  );
}
