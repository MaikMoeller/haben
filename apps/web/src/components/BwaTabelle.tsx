import {
  BWA_ANTEIL,
  BWA_PLAN_ERKLAERUNG,
  bwaAbweichungText,
  bwaAnteilText,
  bwaZeileLeer,
  bwaSpalten,
  bwaZeitraumText,
  formatEuro,
  mitPlanvergleich,
  sichtbareZeilen,
  type BwaSpalten,
  type Cents,
  type PlanRichtung,
  type Zeitraum,
} from "@haben/core";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { BwaBericht, BwaZeileWerte } from "../server/modules/auswertungen/index.ts";
import { ScrollBox } from "./ScrollTable.tsx";
import { Status } from "./Status.tsx";

/*
 * Tabelle der BWA (#1380) für Form 43 und Form 01: Zeitraum mit Anteil (#1635), Vergleich mit Abweichung, kumuliert, mit Plan
 * dazu die Richtung und was im Jahr noch offen ist (#1611). Eine Zeile öffnet sich per Link. „Leere Zeilen anzeigen“ (#1635)
 * setzt `leer` in der Adresse.
 */

export function BwaTabelle({
  bericht,
  zeitraum,
  offen,
  leer,
  titel,
  aufklappbar,
  children,
}: {
  bericht: BwaBericht;
  zeitraum: Zeitraum;
  offen: string | undefined;
  /** Auch Zeilen, die in allen Spalten 0 sind */
  leer: boolean;
  titel: string;
  /** Zeilen mit Beträgen, die sich öffnen lassen */
  aufklappbar: readonly string[];
  children: ReactNode;
}) {
  const spalten = bwaSpalten(bericht);
  const form = bericht.kapitalgesellschaft ? "form01" : "form43";
  const navigate = useNavigate({ from: "/auswertungen/bwa" });
  return (
    <section className="card">
      <div className="chart-head bwa-kopf">
        <h2>{titel}</h2>
        <label className="checkbox">
          <input type="checkbox" checked={leer} onChange={(e) => navigate({ search: (s) => ({ ...s, leer: e.target.checked ? 1 : undefined }) })} />
          Leere Zeilen anzeigen
        </label>
      </div>
      {children}
      <p className="small muted">Anteil: {BWA_ANTEIL[form]}.</p>
      {mitPlanvergleich(bericht) && <p className="small muted">{BWA_PLAN_ERKLAERUNG[form]}</p>}
      {/* Mit langen Spaltenköpfen (von–bis) und Vergleich ist die Tabelle auch am Desktop breiter als die Karte: Sie rollt darin */}
      <ScrollBox label={`BWA ${bwaZeitraumText(zeitraum)}`}>
        <table className="report-table euer-table">
          <caption className="visually-hidden">BWA {bwaZeitraumText(zeitraum)}</caption>
          <thead>
            <tr>
              <th scope="col">Position</th>
              <th scope="col" className="num">
                {spalten.zeitraum}
              </th>
              <th scope="col" className="num">
                Anteil
              </th>
              {spalten.vergleich && (
                <>
                  <th scope="col" className="num">
                    {spalten.vergleich}
                  </th>
                  <th scope="col" className="num">
                    Abweichung
                  </th>
                  <th scope="col" className="num">
                    in %
                  </th>
                </>
              )}
              {spalten.richtung && <th scope="col">{spalten.richtung}</th>}
              {[spalten.kumuliert, spalten.vergleichKumuliert, spalten.offen].map(
                (kopf) =>
                  kopf && (
                    <th scope="col" className="num" key={kopf}>
                      {kopf}
                    </th>
                  ),
              )}
            </tr>
          </thead>
          <tbody>
            {sichtbareZeilen(bericht.zeilen, leer).map((z) => (
              <BwaZeile key={z.key} zeile={z} spalten={spalten} offen={z.key === offen} aufklappbar={z.art === "zeile" && aufklappbar.includes(z.key)} />
            ))}
          </tbody>
        </table>
      </ScrollBox>
    </section>
  );
}

/** „–“ in Zeilen, die niemand plant */
const betragText = (betrag: Cents | null | undefined) => (betrag == null ? "–" : formatEuro(betrag));

/** Über, unter oder im Plan; die Farbe sagt dazu, ob das für das Ergebnis besser oder schlechter ist */
function Richtung({ richtung: { text, bewertung } }: { richtung: PlanRichtung }) {
  return <Status tone={bewertung === "besser" ? "ok" : bewertung === "schlechter" ? "warn" : "neutral"}>{text}</Status>;
}

function BwaZeile({ zeile: z, spalten, offen, aufklappbar }: { zeile: BwaZeileWerte; spalten: BwaSpalten; offen: boolean; aufklappbar: boolean }) {
  // Leere Zeilen (nur mit „Leere Zeilen anzeigen“) leise wie in der EÜR
  const klasse = z.art === "summe" ? "euer-total" : z.art === "ergebnis" ? "euer-result" : bwaZeileLeer(z) ? "euer-zero" : undefined;
  return (
    <tr className={klasse}>
      <th scope="row" className={z.art === "zeile" ? "euer-label" : undefined}>
        {aufklappbar ? (
          <Link
            from="/auswertungen/bwa"
            search={(s) => ({ ...s, zeile: offen ? undefined : z.key })}
            hash={offen ? undefined : "details"}
            aria-expanded={offen}
          >
            {z.label}
          </Link>
        ) : (
          z.label
        )}
      </th>
      <td className="num">{formatEuro(z.betrag)}</td>
      <td className="num">{bwaAnteilText(z.anteil)}</td>
      {spalten.vergleich && (
        <>
          <td className="num">{betragText(z.vergleich)}</td>
          <td className="num">{betragText(z.abweichung?.betrag)}</td>
          <td className="num">{bwaAbweichungText(z.abweichung?.prozent ?? null)}</td>
        </>
      )}
      {spalten.richtung && <td className="bwa-plan-richtung">{z.plan?.richtung ? <Richtung richtung={z.plan.richtung} /> : "–"}</td>}
      <td className="num">{formatEuro(z.kumuliert)}</td>
      {spalten.vergleichKumuliert && <td className="num">{betragText(z.vergleichKumuliert)}</td>}
      {spalten.offen && <td className="num">{betragText(z.plan?.offen)}</td>}
    </tr>
  );
}
