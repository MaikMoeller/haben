import { BWA_ERKLAERUNG, formatEuro, wirtschaftsjahrZu, type Zeitraum } from "@haben/core";
import { formatDate } from "../lib/format.ts";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { siehtSeite } from "../lib/rollen.ts";
import type { BwaForm01Anlage, BwaForm01Konto } from "../server/modules/auswertungen/index.ts";
import { ScrollBox } from "./ScrollTable.tsx";

/*
 * Teile der BWA für GmbH und UG (#1380): Kurzfristige Erfolgsrechnung nach dem Aufbau der DATEV-Form 01, periodengerecht.
 * Eine Zeile öffnet ihre Konten, je Konto führt ein Link auf das Kontenblatt für genau den Zeitraum der BWA. Stehen darin
 * Beträge aus dem Anlagenverzeichnis (AfA anteilig, #1635), folgen sie je Anlage mit Link. Beide Tabellen stehen in einer
 * ScrollBox und sind gleich breit (.bwa-konten-tabellen): Die Beträge stehen untereinander, auch wenn sie am Handy rollen.
 */

export function Form01Hinweis() {
  return <p className="small muted">{BWA_ERKLAERUNG.form01} Eine Zeile öffnet ihre Konten.</p>;
}

/**
 * Das Kontenblatt zeigt einen Zeitraum innerhalb eines Wirtschaftsjahres (#2880). Reicht die BWA über dessen Beginn, öffnet
 * der Link das Wirtschaftsjahr, in dem der Zeitraum endet, ab seinem ersten Tag.
 */
function kontenblattZeitraum({ von, bis }: Zeitraum, beginnMonat: number): Zeitraum {
  const beginn = wirtschaftsjahrZu(bis, { beginnMonat }).von;
  return von >= beginn ? { von, bis } : { von: beginn, bis };
}

export function BwaKonten({
  titel,
  zeitraum,
  konten,
  anlagen,
  rolle,
  wirtschaftsjahrBeginn,
  children,
}: {
  titel: string;
  zeitraum: Zeitraum;
  konten: BwaForm01Konto[];
  anlagen: BwaForm01Anlage[];
  rolle: string;
  wirtschaftsjahrBeginn: number;
  /** Mit Plan: woraus er besteht */
  children?: ReactNode;
}) {
  const blatt = kontenblattZeitraum(zeitraum, wirtschaftsjahrBeginn);
  const linkTitel = blatt.von === zeitraum.von ? "Kontenblatt im Zeitraum" : `Kontenblatt ab ${formatDate(blatt.von)}`;
  return (
    <section className="card bwa-details" id="details" aria-labelledby="details-titel">
      <h2 id="details-titel">{titel}</h2>
      {children}
      {konten.length === 0 && <p className="muted">Keine Beträge im Zeitraum.</p>}
      {(konten.length > 0 || anlagen.length > 0) && (
        // Beide Tabellen in einem Rahmen: gleich breit, auch wenn die Konten am Handy breiter sind als die Karte (#1635)
        <ScrollBox label={anlagen.length > 0 ? "Konten und Anlagen" : "Konten"}>
          <div className="bwa-konten-tabellen">
            {konten.length > 0 && (
              <table className="report-table">
                <caption className="visually-hidden">Konten</caption>
                <thead>
                  <tr>
                    <th scope="col">Konto</th>
                    <th scope="col">Bezeichnung</th>
                    <th scope="col" className="num">
                      Betrag
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {konten.map((k) => (
                    <KontoZeile key={k.konto} konto={k} blatt={blatt} linkTitel={linkTitel} />
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row" colSpan={2}>
                      Summe
                    </th>
                    <td className="num">{formatEuro(konten.reduce((s, k) => s + k.betrag, 0))}</td>
                  </tr>
                </tfoot>
              </table>
            )}
            {anlagen.length > 0 && (
              <table className="report-table">
                <caption>Davon aus dem Anlagenverzeichnis</caption>
                <thead>
                  <tr>
                    <th scope="col">Anlage</th>
                    <th scope="col" className="num">
                      Betrag
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {anlagen.map((a) => (
                    <AnlageZeile key={a.id} anlage={a} rolle={rolle} />
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </ScrollBox>
      )}
    </section>
  );
}

/** Ein Konto der Zeile; die Nummer öffnet das Kontenblatt im Zeitraum der BWA */
function KontoZeile({ konto: k, blatt, linkTitel }: { konto: BwaForm01Konto; blatt: Zeitraum; linkTitel: string }) {
  return (
    <tr>
      <td className="mono">
        <Link to="/konten/$konto" params={{ konto: k.konto }} search={{ von: blatt.von, bis: blatt.bis }} title={linkTitel}>
          {k.konto}
        </Link>
      </td>
      <td>{k.name}</td>
      <td className="num">{formatEuro(k.betrag)}</td>
    </tr>
  );
}

/** Eine Anlage in der Zeile: ihr Anteil im Zeitraum, der Name führt zur Anlage (ohne Recht auf die Seite nur der Name) */
function AnlageZeile({ anlage: a, rolle }: { anlage: BwaForm01Anlage; rolle: string }) {
  return (
    <tr>
      <td>
        {siehtSeite(rolle, `/anlagen/${a.id}`) ? (
          <Link to="/anlagen/$id" params={{ id: a.id }}>
            {a.name}
          </Link>
        ) : (
          a.name
        )}
      </td>
      <td className="num">{formatEuro(a.betrag)}</td>
    </tr>
  );
}
