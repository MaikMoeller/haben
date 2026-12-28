import { formatEuro, recurrenceLabel, vertragswert, type Cents } from "@haben/core";
import type { ReactNode } from "react";
import { daysUntil, formatDate } from "../lib/format.ts";
import { kuendigungTon } from "../lib/vertragslaufzeit.ts";
import { ScrollBox } from "./ScrollTable.tsx";
import { Status } from "./Status.tsx";

/*
 * Eine Seite der Auswertung „Verträge“ (#3887): feste Einnahmen oder feste Ausgaben. In einer schmalen Karte steht jeder
 * Vertrag in drei Zeilen, der Betrag je Monat oben rechts (styles/vertraege.css).
 */

export interface VertragsZeile {
  id: string;
  name: string;
  /** Kunde oder Lieferant, bei Ausgaben auch Kategorie und Privatanteil */
  unterName: string;
  recurrence: string;
  betrag: Cents;
  monat: Cents;
  nextDate: string;
  endDate: string | null;
  endetBald: boolean;
  /** Nächster Kündigungstermin (#4050); null ohne Laufzeit */
  kuendigung: { kuendigenBis: string; vertragsende: string; erledigt: boolean } | null;
}

function Ende({ endDate, endetBald }: Pick<VertragsZeile, "endDate" | "endetBald">) {
  if (!endDate) return <>–</>;
  if (!endetBald) return <>{formatDate(endDate)}</>;
  return (
    <Status tone="warn" emphasis="notice" detail={`am ${formatDate(endDate)}`}>
      Endet bald
    </Status>
  );
}

/** Bis zum Ende der Laufzeit verlängert sich der Vertrag, wenn niemand kündigt: Der Kündigungstag steht deshalb vor dem Vertragsende */
function Kuendigung({ kuendigenBis, vertragsende, erledigt }: NonNullable<VertragsZeile["kuendigung"]>) {
  return (
    <Status {...kuendigungTon(daysUntil(kuendigenBis), erledigt)} detail={`Vertragsende ${formatDate(vertragsende)}`}>
      {erledigt ? "Abgehakt" : `Kündigen bis ${formatDate(kuendigenBis)}`}
    </Status>
  );
}

/** `link`: der Name als Link zur Vorlage, für die Steuerberatung nur der Name */
export function VertragsTabelle({ name, zeilen, link }: { name: string; zeilen: readonly VertragsZeile[]; link: (zeile: VertragsZeile) => ReactNode }) {
  const summe = vertragswert(zeilen);
  return (
    <ScrollBox label={name}>
      <table className="report-table vertraege-table" aria-label={name}>
        <thead>
          <tr>
            <th scope="col">Vertrag</th>
            <th scope="col">Intervall</th>
            <th scope="col" className="num">
              Je Termin
            </th>
            <th scope="col" className="num">
              Je Monat
            </th>
            <th scope="col" className="vertrag-naechster">
              Nächster Termin
            </th>
            <th scope="col" className="vertrag-ende">
              Ende
            </th>
          </tr>
        </thead>
        <tbody>
          {zeilen.map((z) => (
            <tr key={z.id}>
              <td className="vertrag-name">
                {link(z)}
                <div className="small muted">{z.unterName}</div>
              </td>
              <td className="vertrag-intervall">{recurrenceLabel(z.recurrence)}</td>
              <td className="num vertrag-termin">{formatEuro(z.betrag)}</td>
              <td className="num vertrag-monat">{formatEuro(z.monat)}</td>
              <td className="vertrag-naechster">{formatDate(z.nextDate)}</td>
              <td className={z.kuendigung ? "vertrag-ende vertrag-kuendigung" : z.endDate ? "vertrag-ende" : "vertrag-ende vertrag-ohne-ende"}>
                {/* Mit beidem zählt der Kündigungstag: Er kommt vor dem eingetragenen Ende */}
                {z.kuendigung ? <Kuendigung {...z.kuendigung} /> : <Ende endDate={z.endDate} endetBald={z.endetBald} />}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" colSpan={3}>
              Summe
            </th>
            <td className="num vertrag-monat">{formatEuro(summe.monat)}</td>
            <td colSpan={2} className="vertrag-jahr">
              {formatEuro(summe.jahr)} im Jahr
            </td>
          </tr>
        </tfoot>
      </table>
    </ScrollBox>
  );
}
