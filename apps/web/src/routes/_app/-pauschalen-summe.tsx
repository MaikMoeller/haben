import { formatEuro, type Cents } from "@haben/core";

/** Was die Summenkarte nennt: die gebuchten Pauschalen und der Anteil, der in der Anlage EÜR steht (#3151) */
export interface Summenstand {
  /** Alles, was im Jahr an Pauschalen gebucht ist */
  gezahlt: Cents;
  /** Dasselbe ohne die Tagespauschale, die mit dem Arbeitszimmer zusammenfällt — die Zahl der Anlage EÜR */
  einkommenswirksam: Cents;
}

/**
 * Die Summenkarte der Pauschalen-Seite. Sie zeigt den Betrag, den die Anlage EÜR ausweist, und nennt den
 * ausgeschlossenen Anteil nur beschriftet daneben: § 4 Abs. 5 Satz 1 Nr. 6c Satz 3 EStG nimmt die Tagespauschale aus
 * der Erklärung, soweit das Arbeitszimmer abgezogen wird. Zwei gleichrangige Zahlen für dieselbe Größe lesen sich sonst
 * wie ein Rechenfehler (#3151).
 */
export function SummenKarte({ year, summe, ausschluss }: { year: number; summe: Summenstand; ausschluss: Cents }) {
  return (
    <div className="card">
      <div className="kpi-label">Zusammen {year}</div>
      <div className="kpi-value">{formatEuro(summe.einkommenswirksam)}</div>
      <div className="small muted">weniger Gewinn laut EÜR</div>
      {ausschluss > 0 && (
        <div className="small muted">
          {formatEuro(summe.gezahlt)} gebucht, davon {formatEuro(ausschluss)} nicht in der EÜR
        </div>
      )}
    </div>
  );
}
