import {
  BWA_ANTEIL,
  bwaAbweichungText,
  bwaAnteilText,
  bwaZeileLeer,
  bwaKumuliertText,
  bwaZeitraumText,
  formatEuro,
  sichtbareZeilen,
  type Zeitraum,
} from "@haben/core";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { BwaBericht, BwaZeileWerte } from "../server/modules/auswertungen/index.ts";
import { ScrollBox } from "./ScrollTable.tsx";

/*
 * Tabelle der BWA (#1380) für Form 43 und Form 01: Zeitraum mit Anteil (#1635), Vergleich mit Abweichung, kumuliert; eine
 * Zeile öffnet sich per Link. „Leere Zeilen anzeigen“ (#1635) setzt `leer` in der Adresse.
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
  const mitVergleich = bericht.vergleich !== null;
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
      <p className="small muted">Anteil: {BWA_ANTEIL[bericht.kapitalgesellschaft ? "form01" : "form43"]}.</p>
      {/* Mit langen Spaltenköpfen (von–bis) und Vergleich ist die Tabelle auch am Desktop breiter als die Karte: Sie rollt darin */}
      <ScrollBox label={`BWA ${bwaZeitraumText(zeitraum)}`}>
        <table className="report-table euer-table">
          <caption className="visually-hidden">BWA {bwaZeitraumText(zeitraum)}</caption>
          <thead>
            <tr>
              <th scope="col">Position</th>
              <th scope="col" className="num">
                {bwaZeitraumText(zeitraum, true)}
              </th>
              <th scope="col" className="num">
                Anteil
              </th>
              {mitVergleich && (
                <>
                  <th scope="col" className="num">
                    {bwaZeitraumText(bericht.vergleich!, true)}
                  </th>
                  <th scope="col" className="num">
                    Abweichung
                  </th>
                  <th scope="col" className="num">
                    in %
                  </th>
                </>
              )}
              <th scope="col" className="num">
                {bwaKumuliertText(bericht.kumuliert)}
              </th>
              {bericht.vergleichKumuliert && (
                <th scope="col" className="num">
                  {bwaKumuliertText(bericht.vergleichKumuliert)}
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {sichtbareZeilen(bericht.zeilen, leer).map((z) => (
              <BwaZeile
                key={z.key}
                zeile={z}
                mitVergleich={mitVergleich}
                kumuliertVergleich={bericht.vergleichKumuliert !== null}
                offen={z.key === offen}
                aufklappbar={z.art === "zeile" && aufklappbar.includes(z.key)}
              />
            ))}
          </tbody>
        </table>
      </ScrollBox>
    </section>
  );
}

function BwaZeile({
  zeile: z,
  mitVergleich,
  kumuliertVergleich,
  offen,
  aufklappbar,
}: {
  zeile: BwaZeileWerte;
  mitVergleich: boolean;
  kumuliertVergleich: boolean;
  offen: boolean;
  aufklappbar: boolean;
}) {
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
      {mitVergleich && (
        <>
          <td className="num">{formatEuro(z.vergleich ?? 0)}</td>
          <td className="num">{formatEuro(z.abweichung?.betrag ?? 0)}</td>
          <td className="num">{bwaAbweichungText(z.abweichung?.prozent ?? null)}</td>
        </>
      )}
      <td className="num">{formatEuro(z.kumuliert)}</td>
      {kumuliertVergleich && <td className="num">{formatEuro(z.vergleichKumuliert ?? 0)}</td>}
    </tr>
  );
}
