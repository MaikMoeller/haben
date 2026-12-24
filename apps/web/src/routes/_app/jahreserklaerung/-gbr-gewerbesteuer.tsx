import { formatEuro, formatHundredths } from "@haben/core";
import { useServerFn } from "@tanstack/react-start";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { ScrollTable } from "../../../components/ScrollTable.tsx";
import type { Data } from "../../../components/jahreserklaerung/typen.ts";
import { useAction } from "../../../lib/use-action.ts";
import { GbrGewstAbgabe } from "./-gbr-gewst-abgabe.tsx";
import { useGewstAngaben } from "./-gewst-angaben.tsx";
import { Werteblatt } from "./-gewst-werteblatt.tsx";
import { saveBase64File } from "../../../lib/download.ts";
import { getGbrGewstCsv, saveGbrGewerbesteuerFn } from "../../../server/functions/gbr.ts";

type Daten = NonNullable<Data["gbrGewerbesteuer"]>;

/** Kopf der Spalte Gewerbesteuer bei den Anteilen: laut Bescheid oder, ohne Eintrag, laut eigener Rechnung (§ 35 Abs. 2 Satz 1 EStG) */
export function gewstSpalte(laut: "bescheid" | "rechnung"): string {
  return laut === "bescheid" ? "Gewerbesteuer laut Bescheid" : "Gewerbesteuer laut Rechnung von Haben, kein Bescheid eingetragen";
}

/**
 * Gewerbesteuer der gewerblichen GbR (#2542): Angaben, Werteblatt und Anteile am Messbetrag nach § 35 EStG. Mit dem
 * Sonderbetrieb (#2541); als Sondervergütung erfasste Zahlungen an Gesellschafter nimmt die Hinzurechnung heraus (docs/gbr-gewerbesteuer.md).
 */
export function GbrGewerbesteuer({ data, daten }: { data: Data; daten: Daten }) {
  const { year } = data;
  const save = useServerFn(saveGbrGewerbesteuerFn);
  const { eingabe, ungespeichert } = useGewstAngaben(year, daten, {
    speichern: (angaben) => save({ data: { year, angaben } }),
    ohneBescheid: "Dann verteilt Haben die eigene Rechnung.",
  });
  const downloaden = useServerFn(getGbrGewstCsv);
  const { busy, notice, run } = useAction();
  return (
    <section className="card jump-target" id="gewerbesteuer" aria-labelledby="gbr-gewst-heading" style={{ gap: 12 }}>
      <h2 id="gbr-gewst-heading" style={{ margin: 0 }}>
        Gewerbesteuer {year}
      </h2>
      <p className="small muted" style={{ margin: 0, maxWidth: 760 }}>
        Gewinn laut Anlage EÜR und Sonderergebnis der Gesellschafter, Hinzurechnung nach § 8 Nr. 1 GewStG aus den Ausgaben der EÜR und den Zinsen im
        Sonderbetrieb, Kürzungen und Gewerbeverlust wie eingetragen, Freibetrag 24.500 € für Personengesellschaften. Zinsen und Miete, die die GbR einem
        Gesellschafter zahlt, zählen nicht dazu, wenn du sie im Sonderbetrieb als Sondervergütung erfasst hast.
      </p>
      {eingabe}
      {daten.steuer && <Werteblatt vorschlag={!daten.gespeichert} year={year} s={daten.steuer} hebesatz={daten.angaben?.hebesatz} />}
      {daten.steuer && (
        <div className="actions">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void run(async () => saveBase64File(await downloaden({ data: year }), "text/csv;charset=utf-8"))}
          >
            Gewerbesteuer als CSV herunterladen
          </button>
          <NoticeBanner notice={notice} />
        </div>
      )}
      {daten.abweichung && (
        <p role="status">
          Das Werteblatt weicht vom Stand bei der Abgabe ab. Prüfe, ob du die Erklärung berichtigen musst. Das Jahresarchiv enthält den damaligen Stand.
        </p>
      )}
      <GbrGewstAbgabe data={data} daten={daten} ungespeichert={ungespeichert} />
      {daten.steuer && daten.tatsaechlich && daten.anteile.length > 0 && <Messanteile anteile={daten.anteile} laut={daten.tatsaechlich.laut} />}
      {daten.steuer && daten.anteile.length === 0 && (
        <p className="small" style={{ margin: 0 }}>
          Ohne Verteilungsschlüssel für {year} rechnet Haben keine Anteile am Steuermessbetrag; sie richten sich nach dem Schlüssel (§ 35 Abs. 2 Satz 2 EStG).
        </p>
      )}
    </section>
  );
}

/** § 35 Abs. 2 EStG: Anteil am Messbetrag je Gesellschafter; die Ermäßigung selbst rechnet seine Einkommensteuer */
function Messanteile({ anteile, laut }: { anteile: Daten["anteile"]; laut: "bescheid" | "rechnung" }) {
  return (
    <>
      <h3 style={{ margin: 0 }}>Anteile am Steuermessbetrag und an der Gewerbesteuer (§ 35 EStG)</h3>
      <ScrollTable className="report-table">
        <thead>
          <tr>
            <th scope="col">Nr.</th>
            <th scope="col">Gesellschafter</th>
            <th scope="col" className="num">
              Anteil
            </th>
            <th scope="col" className="num">
              Messbetrag
            </th>
            <th scope="col" className="num">
              {gewstSpalte(laut)}
            </th>
          </tr>
        </thead>
        <tbody>
          {anteile.map((a) => (
            <tr key={a.number}>
              <td>{a.number}</td>
              <th scope="row">{a.name}</th>
              <td className="num">{formatHundredths(a.prozent)} %</td>
              <td className="num">{formatEuro(a.messbetrag)}</td>
              <td className="num">{formatEuro(a.gewst)}</td>
            </tr>
          ))}
        </tbody>
      </ScrollTable>
      <p className="small muted" style={{ margin: 0 }}>
        Nach dem Verteilungsschlüssel des Jahres; Vorabgewinne zählen dabei nicht (§ 35 Abs. 2 Satz 2 EStG). Den Anteil als Prozentsatz mit zwei
        Nachkommastellen (Satz 4) trägst du in die Feststellungserklärung ein. Daneben stehen die Beträge in Euro; festgestellt wird auch die tatsächlich zu
        zahlende Gewerbesteuer (Satz 1), hier verteilt nach demselben Schlüssel. Die Ermäßigung der Einkommensteuer rechnet Haben nicht.
      </p>
    </>
  );
}
