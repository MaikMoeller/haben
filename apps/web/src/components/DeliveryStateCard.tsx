import { deliveryRemainder, formatQuantityWithUnit } from "@haben/core";

interface Line {
  position: number;
  description: string;
  unit: string;
  confirmed: number;
  delivered: number;
  open: number;
}

/** Je Position der Auftragsbestätigung, was geliefert und was offen ist (#2712); am Handy je Position gestapelt */
export function DeliveryStateCard({ lines, cancelled = false }: { lines: Line[]; cancelled?: boolean }) {
  // Nach dem Storno (#4707) ist nichts mehr offen; was fehlt, ist storniert
  const rest = cancelled ? "Storniert" : "Offen";
  return (
    <section className="card" aria-labelledby="delivery-state-heading">
      <h2 id="delivery-state-heading">Lieferstand</h2>
      <table className="report-table stack-table" aria-labelledby="delivery-state-heading">
        <thead>
          <tr>
            <th scope="col">Position</th>
            <th scope="col" className="num">
              Bestätigt
            </th>
            <th scope="col" className="num">
              Geliefert
            </th>
            <th scope="col" className="num">
              {rest}
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.position}>
              {/* Lange Bezeichnungen ohne Trennstelle schieben die Tabelle sonst aus der Karte */}
              <th scope="row" style={{ overflowWrap: "anywhere" }}>
                {line.description}
              </th>
              <td className="num" data-label="Bestätigt">
                {formatQuantityWithUnit(line.confirmed, line.unit)}
              </td>
              <td className="num" data-label="Geliefert">
                {formatQuantityWithUnit(line.delivered, line.unit)}
              </td>
              <td className="num" data-label={rest}>
                {formatQuantityWithUnit(cancelled ? deliveryRemainder(line.confirmed, line.delivered) : line.open, line.unit)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
