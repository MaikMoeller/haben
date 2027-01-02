import { formatEuro, type PlanHerkunftBestandteil } from "@haben/core";
import { ScrollTable } from "./ScrollTable.tsx";

/* Im Vergleich mit dem Plan (#1611): woraus der Planbetrag der aufgeklappten Zeile im Zeitraum besteht, statt „Warum?“ */

export function BwaPlanHerkunft({ teile, geplant }: { teile: readonly PlanHerkunftBestandteil[]; geplant: boolean }) {
  return (
    <section className="bwa-warum" aria-labelledby="plan-herkunft-titel">
      <h3 id="plan-herkunft-titel">Woher der Plan kommt</h3>
      {teile.length === 0 ? (
        <p className="muted">{geplant ? "Für diese Zeile ist im Zeitraum nichts geplant." : "Diese Zeile lässt sich nicht planen."}</p>
      ) : (
        <ScrollTable className="report-table">
          <caption className="visually-hidden">Woher der Plan kommt</caption>
          <thead>
            <tr>
              <th scope="col">Herkunft</th>
              <th scope="col">Bezeichnung</th>
              <th scope="col" className="num">
                Plan
              </th>
            </tr>
          </thead>
          <tbody>
            {teile.map((teil, i) => (
              <tr key={`${teil.herkunft}-${teil.bezeichnung}-${i}`}>
                <td>{teil.herkunft}</td>
                <td className="bwa-plan-bezeichnung">{teil.bezeichnung || "–"}</td>
                <td className="num">{formatEuro(teil.betrag)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colSpan={2}>
                Plan der Zeile
              </th>
              <td className="num">{formatEuro(teile.reduce((summe, teil) => summe + teil.betrag, 0))}</td>
            </tr>
          </tfoot>
        </ScrollTable>
      )}
    </section>
  );
}
