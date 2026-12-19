import type { ReactNode } from "react";

export interface TotalsRow {
  label: string;
  /** Fertig formatiert: Die Währung kennt nur der Editor */
  amount: string;
}

/**
 * Summen unter einem Formular, rechtsbündig wie auf dem Blatt: Zeilen, darunter mit Linie das Gesamt. Für Rechnung und
 * verwandte Belege (`Summen`), Dauerbeleg und Mahnung. Der Belegeditor hat eine eigene Tabelle (`BelegSummen`): Er stellt
 * den Positionen in einer zweiten Spalte mit Feldern gegenüber, was auf dem Beleg steht.
 */
export function TotalsTable(props: {
  rows: readonly TotalsRow[];
  total: TotalsRow;
  className?: string;
  /** Name der Tabelle für Screenreader, wo die Überschrift der Karte sie nicht schon benennt */
  caption?: string;
  /** Eigene Tabellenzeilen über den Beträgen, etwa der Gesamtrabatt mit seinem Feld */
  before?: ReactNode;
  /** Hinweis unter dem Gesamt */
  note?: string | null;
}) {
  const { rows, total, className, caption, before, note } = props;
  return (
    <table className={className ? `summen-tabelle ${className}` : "summen-tabelle"}>
      {caption && <caption className="visually-hidden">{caption}</caption>}
      <tbody>
        {before}
        {rows.map((row) => (
          <tr key={row.label}>
            <th scope="row">{row.label}</th>
            <td className="num">{row.amount}</td>
          </tr>
        ))}
        <tr className="summen-gesamt">
          <th scope="row">{total.label}</th>
          <td className="num">{total.amount}</td>
        </tr>
        {note && (
          <tr>
            <td colSpan={2} className="small muted">
              {note}
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}
