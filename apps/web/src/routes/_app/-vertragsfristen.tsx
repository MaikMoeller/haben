import { Erklaerung } from "../../components/Erklaerung.tsx";
import { FristStatus } from "../../components/FristStatus.tsx";
import { formatDate } from "../../lib/format.ts";
import type { getFristen } from "../../server/functions/fristen.ts";

type Frist = Awaited<ReturnType<typeof getFristen>>["fristen"][number];

/**
 * Letzte Kündigungstage laufender Verträge (#4050) in eigener Karte unter den Steuerfristen, damit niemand die einen für die
 * anderen hält. Abgehakte bleiben in der Liste, bis der Tag vorbei ist. Ohne Laufzeit an einer Vorlage fehlt die Karte.
 */
export function Vertragsfristen({ fristen, today }: { fristen: Frist[]; today: string }) {
  if (fristen.length === 0) return null;
  return (
    <section className="card fristen-card" aria-labelledby="vertragsfristen">
      <h2 id="vertragsfristen">Vertragsfristen</h2>
      <table className="report-table stack-table fristen-table fristen-vertraege">
        <thead>
          <tr>
            <th scope="col">Kündigen bis</th>
            <th scope="col">Vertrag</th>
            <th scope="col">Vertragsende</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {fristen.map((frist) => {
            const { name, ende } = frist.vertrag!;
            return (
              <tr key={frist.id} className="fristen-zeile">
                <td data-label="Datum">{formatDate(frist.datum)}</td>
                <td data-label="Frist">
                  <span className="fristen-titel">
                    <a href={frist.link}>{name}</a>
                    <Erklaerung name={`Erklärung zu ${name}`}>{frist.detail}</Erklaerung>
                  </span>
                </td>
                <td data-label="Vertragsende">{formatDate(ende)}</td>
                <td data-label="Status">
                  <FristStatus frist={frist} today={today} erledigt="Abgehakt" />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
