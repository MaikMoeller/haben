import { formatEuro } from "@haben/core";
import { useAfaBuchen } from "../../../components/AfaBuchen.tsx";
import { NewTabLink } from "../../../components/NewTabLink.tsx";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { ELSTER_KIND_LABEL, filingState, jahresergebnisFakt } from "../../../lib/elster.ts";
import { formatDate } from "../../../lib/format.ts";
import { ohneAfa } from "../../../lib/offene-afa.ts";
import { ScrollTable } from "../../../components/ScrollTable.tsx";
import { HistoryList, outcomeError, outcomeStatus, outcomeTicket } from "../../../components/HistoryList.tsx";
import { TaxReturnCard } from "../../../components/jahreserklaerung/TaxReturnCard.tsx";
import { cardIssues, sperrgrund } from "../../../components/jahreserklaerung/TaxReturnIssues.tsx";
import { ErklaerteZeilen } from "../../../components/jahreserklaerung/ErklaerteZeilen.tsx";
import { EuerTabelle } from "../../../components/jahreserklaerung/EuerTabelle.tsx";
import type { Data } from "../../../components/jahreserklaerung/typen.ts";
import { UstTabelle } from "../../../components/jahreserklaerung/UstTabelle.tsx";
import { FORM_LABEL, SubmitPanel } from "./-jahr-senden.tsx";

export function UstSection({ data }: { data: Data }) {
  const { ust } = data;
  return (
    <TaxReturnCard
      id="ust"
      name="Umsatzsteuererklärung"
      title="Umsatzsteuer"
      state={filingState(ust)}
      issues={cardIssues(ust.issues)}
      // Nach einem Vermerk zählt der abgegebene Betrag, rechts steht Habens Rechnung
      result={jahresergebnisFakt("ust", ust.submitted?.amount ?? ust.anzeige.abschluss)}
      figures={
        <>
          <ErklaerteZeilen form="ust" year={data.year} zeilen={ust.erklaert} vermerkt={ust.submitted !== null} />
          <UstTabelle data={data} />
        </>
      }
      submission={<SubmitPanel form="ust" data={data} sperrgrund={sperrgrund(ust.issues)} sent={Boolean(ust.sent)} submitted={ust.submitted} />}
    />
  );
}

/**
 * Der Abruf der Jahresaufstellung (#2934) hängt an der Datenlage, nicht an der Zahl der Anlage EÜR und nicht an der
 * Rechtsform: Belege mit `arbeitszimmer` gibt es auch in der GbR. `vorhanden` entscheidet der Server
 * (`arbeitszimmerAufstellungVorhanden`, dieselbe Entscheidung wie `arbeitszimmerAufstellungJahr`); `figures.arbeitszimmer`
 * taugt dafür nicht, weil es einen Beleg erst mit der Zahlung trägt (§ 11 EStG).
 */
export function ArbeitszimmerAufstellungLink({ year, vorhanden }: { year: number; vorhanden: boolean }) {
  if (!vorhanden) return null;
  return (
    <p className="small">
      <NewTabLink href={`/api/jahreserklaerung/arbeitszimmer/${year}`}>Jahresaufstellung des Arbeitszimmers (PDF)</NewTabLink>{" "}
      <span className="muted">Flächenanteil, Zeiträume und die Jahrespauschale getrennt; das Blatt addiert die beiden Wege nicht.</span>
    </p>
  );
}

export function EuerSection({ data }: { data: Data }) {
  const { euer } = data;
  // Fehlt nur die AfA des Jahres, lässt sie sich hier buchen (#2884); die Anlage EÜR gibt es nie in GmbH und UG, Privatnutzung also immer
  const afa = useAfaBuchen(euer.afaBuchen ?? ohneAfa(data.year), { person: true, zuDenAnlagen: true });
  const afaKnopf = euer.afaBuchen?.buchbar ? (
    <button type="button" className="btn btn-sm" onClick={afa.oeffnen} disabled={afa.busy}>
      {afa.titel}
    </button>
  ) : null;
  return (
    <TaxReturnCard
      id="euer"
      name="Anlage EÜR"
      title="Anlage EÜR"
      state={filingState(euer)}
      issues={cardIssues(euer.issues, { "afa-buchen": afaKnopf })}
      result={jahresergebnisFakt("euer", euer.submitted?.amount ?? euer.gewinn)}
      figures={
        <>
          <NoticeBanner notice={afa.notice} />
          {afa.rueckfrage}
          <ErklaerteZeilen form="euer" year={data.year} zeilen={euer.erklaert} vermerkt={euer.submitted !== null} />
          <EuerTabelle data={data} />
          <ArbeitszimmerAufstellungLink year={data.year} vorhanden={data.arbeitszimmerAufstellung} />
          {euer.anlagen.length > 0 && (
            <div className="field-group">
              <div className="section-label">Anlagenverzeichnis (Anlage AVEÜR)</div>
              <ScrollTable className="report-table">
                <thead>
                  <tr>
                    <th>Anlage</th>
                    <th className="num">Gruppe</th>
                    <th className="num">Buchwert Beginn</th>
                    <th className="num">AfA</th>
                    <th className="num">Sonder-AfA</th>
                    <th className="num">Abgang</th>
                    <th className="num">Buchwert Ende</th>
                  </tr>
                </thead>
                <tbody>
                  {euer.anlagen.map((a) => (
                    <tr key={`${a.bezeichnung}-${a.anschaffung}`}>
                      <td>
                        {a.bezeichnung}
                        <div className="small muted">
                          {formatDate(a.anschaffung)} · {formatEuro(a.anschaffungskosten)}
                        </div>
                      </td>
                      <td className="num small muted">
                        {a.gruppe === "kfz" ? "Kfz" : a.gruppe === "buero" ? "Büro" : a.gruppe === "sammelposten" ? "Sammelposten" : "Andere"}
                      </td>
                      <td className="num">{formatEuro(a.buchwertBeginn)}</td>
                      <td className="num">{formatEuro(a.afa)}</td>
                      <td className="num">{formatEuro(a.sonderAfa ?? 0)}</td>
                      <td className="num">{a.abgang ? formatEuro(a.abgang) : "–"}</td>
                      <td className="num">{formatEuro(a.buchwertEnde)}</td>
                    </tr>
                  ))}
                </tbody>
              </ScrollTable>
              <p className="small muted">
                Anlagen, die im Jahr angeschafft wurden, stehen mit den Anschaffungskosten im Buchwert zu Beginn. Geringwertige Wirtschaftsgüter gehören nicht
                ins Verzeichnis.
              </p>
            </div>
          )}
        </>
      }
      submission={<SubmitPanel form="euer" data={data} sperrgrund={sperrgrund(euer.issues)} sent={Boolean(euer.sent)} submitted={euer.submitted} />}
    />
  );
}

export function History({ data }: { data: Data }) {
  return (
    <section className="card jump-target" id="verlauf" aria-labelledby="history-heading">
      <h2 id="history-heading">Verlauf {data.year}</h2>
      {data.history.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          Noch nichts geprüft oder gesendet.
        </p>
      ) : (
        <HistoryList
          entries={data.history.map((entry) => ({
            id: entry.id,
            title: FORM_LABEL[entry.form],
            facts: [`${ELSTER_KIND_LABEL[entry.kind]}${entry.correctsId ? " (Berichtigung)" : ""}`, outcomeTicket(entry)],
            error: outcomeError(entry),
            protocolHref: entry.hasPdf ? `/api/protokoll/${entry.id}` : undefined,
            status: outcomeStatus(entry.ok, entry.createdAt),
          }))}
        />
      )}
    </section>
  );
}
