import { formatEuro } from "@haben/core";
import { type ReactNode, useState } from "react";
import type { ConfirmFact } from "../../../components/ConfirmDialog.tsx";
import { Status, Trait } from "../../../components/Status.tsx";
import { useAfaBuchen } from "../../../components/AfaBuchen.tsx";
import { NewTabLink } from "../../../components/NewTabLink.tsx";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { ELSTER_KIND_LABEL, filingState, jahresergebnisFakt } from "../../../lib/elster.ts";
import { formatDate, formatDateTime } from "../../../lib/format.ts";
import { ohneAfa } from "../../../lib/offene-afa.ts";
import { ScrollTable } from "../../../components/ScrollTable.tsx";
import { type HistoryEntry, HistoryList, outcomeError, outcomeStatus, outcomeTicket } from "../../../components/HistoryList.tsx";
import { issuesCount, TaxReturnCard } from "../../../components/jahreserklaerung/TaxReturnCard.tsx";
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

/** `gewaehlt` und `onWahl`: der in der Adresse gewählte Eintrag der Liste „Anlage EÜR für“ (Suchparameter `betrieb`); nur mit Betrieben */
export function EuerSection({ data, gewaehlt, onWahl }: { data: Data; gewaehlt: string | undefined; onWahl: (betrieb: string) => void }) {
  const { betriebe } = data.euer;
  return betriebe ? <EuerJeBetrieb data={data} betriebe={betriebe} gewaehlt={gewaehlt} onWahl={onWahl} /> : <EuerKarte data={data} />;
}

/**
 * Die Anlage EÜR als Karte. Mit eingeschalteten Betrieben zeigt sie einen Betrieb (`betrieb`, `data.euer` und `data.euerRows` tragen dann
 * dessen Werte, EuerJeBetrieb), ohne `betrieb` mit `gesamt` die Summe aller Betriebe ohne Abgabe (#484).
 */
function EuerKarte({
  data,
  betrieb,
  ohneZuordnung = 0,
  gesamt = false,
}: {
  data: Data;
  betrieb?: { id: string; name: string } | undefined;
  /** Gewinnwirkung der Buchungen ohne Zuordnung, die der Rückfall-Betrieb trägt */
  ohneZuordnung?: number;
  gesamt?: boolean;
}) {
  const { euer } = data;
  const bezeichnung = betrieb ? `Anlage EÜR ${betrieb.name}` : gesamt ? "Anlage EÜR Gesamt" : "Anlage EÜR";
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
      name={bezeichnung}
      title={bezeichnung}
      state={gesamt ? null : filingState(euer)}
      issues={cardIssues(euer.issues, { "afa-buchen": afaKnopf })}
      result={jahresergebnisFakt("euer", euer.submitted?.amount ?? euer.gewinn)}
      figures={
        <>
          <NoticeBanner notice={afa.notice} />
          {afa.rueckfrage}
          <ErklaerteZeilen form="euer" year={data.year} zeilen={euer.erklaert} vermerkt={euer.submitted !== null} betriebId={betrieb?.id} />
          <EuerTabelle data={data} />
          {ohneZuordnung !== 0 && (
            <p className="small muted">
              Davon ohne Zuordnung: {formatEuro(ohneZuordnung)}. Haben rechnet es diesem Betrieb zu, weil die Buchungen keine Kostenstelle eines Betriebs
              tragen.
            </p>
          )}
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
      submission={
        gesamt ? (
          <p className="small muted">
            Die Anlage EÜR gibst du je Betrieb ab. Gesamt zeigt die Summe aller Betriebe; übermitteln oder vermerken kannst du beim Betrieb.
          </p>
        ) : (
          <SubmitPanel form="euer" data={data} betrieb={betrieb} sperrgrund={sperrgrund(euer.issues)} sent={Boolean(euer.sent)} submitted={euer.submitted} />
        )
      }
    />
  );
}

/**
 * Mit eingeschalteten Betrieben: eine immer sichtbare Liste aller Betriebe und „Gesamt“ mit Stand und Ergebnis wählt, welche Karte darunter
 * steht (Kacheln wie die Konten der Bankseite, DESIGN.md › Gewählte Karte). Die Wahl steht in der Adresse (DESIGN.md, Filter in der Adresse);
 * ohne sie gilt der erste Betrieb ohne Abgabe, den die Seite beim Laden festhält, damit sie nach einer Abgabe nicht von selbst zum nächsten springt.
 */
function EuerJeBetrieb({
  data,
  betriebe,
  gewaehlt: gewaehltInAdresse,
  onWahl,
}: {
  data: Data;
  betriebe: NonNullable<Data["euer"]["betriebe"]>;
  gewaehlt: string | undefined;
  onWahl: (betrieb: string) => void;
}) {
  const GESAMT = "gesamt";
  const [anfang] = useState(() => betriebe.find((b) => !b.sent && !b.submitted)?.betrieb.id ?? GESAMT);
  // Eine Adresse mit unbekanntem Betrieb (gelöschte Lesezeichen, anderes Jahr) fällt auf den Anfang zurück
  const inAdresse = gewaehltInAdresse === GESAMT || betriebe.some((b) => b.betrieb.id === gewaehltInAdresse) ? gewaehltInAdresse : undefined;
  const gewaehlt = inAdresse ?? anfang;
  const eintrag = betriebe.find((b) => b.betrieb.id === gewaehlt);
  const zeilen = data.euerBetriebe?.find((b) => b.id === gewaehlt)?.euerRows;
  const kachel = (id: string, name: string, stand: ReactNode, ergebnis: ConfirmFact) => (
    <button key={id} type="button" className="konto-kachel" aria-current={id === gewaehlt ? "page" : undefined} onClick={() => onWahl(id)}>
      <span className="konto-kachel-zeile">
        <span className="ellipsis">{name}</span>
        {stand}
      </span>
      <span className="konto-kachel-zeile">
        <span>{ergebnis.label}</span>
        <span className="amount">{ergebnis.value}</span>
      </span>
    </button>
  );
  return (
    // Die Liste gehört zur Karte darunter: enger Abstand
    <div className="stack" style={{ gap: 8 }}>
      <div className="konten-kacheln betriebe-liste" role="group" aria-label="Anlage EÜR für">
        {betriebe.map((b) => {
          // Wie TaxReturnCard: offen zeigt die Zahl der offenen Punkte als Wort des Status, abgegeben den Stand und die Punkte dahinter
          const punkte = issuesCount(cardIssues(b.issues));
          const abgegeben = b.sent ? "Übermittelt" : b.submitted ? "Vermerkt" : null;
          const stand = abgegeben ? (
            <span>
              <Status tone="ok" inline>
                {abgegeben}
              </Status>
              {punkte && <> · {punkte}</>}
            </span>
          ) : (
            (punkte ?? (
              <Status tone="neutral" inline>
                Offen
              </Status>
            ))
          );
          return kachel(b.betrieb.id, b.betrieb.name, stand, jahresergebnisFakt("euer", b.submitted?.amount ?? b.gewinn));
        })}
        {kachel(GESAMT, "Gesamt", <span>ohne Abgabe</span>, jahresergebnisFakt("euer", data.euer.gewinn))}
      </div>
      {eintrag && zeilen ? (
        <EuerKarte
          key={eintrag.betrieb.id}
          data={{ ...data, euer: { ...data.euer, ...eintrag }, euerRows: zeilen }}
          betrieb={eintrag.betrieb}
          ohneZuordnung={eintrag.ohneZuordnung}
        />
      ) : (
        <EuerKarte key={GESAMT} data={data} gesamt />
      )}
    </div>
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
        <HistoryList entries={historyEntries(data.history)} />
      )}
    </section>
  );
}

/** Vermerke außerhalb von Haben zuerst, damit sie beim Kürzen sichtbar bleiben (DESIGN.md, Verlauf), danach die Versuche aus Haben */
function historyEntries(history: Data["history"]): HistoryEntry[] {
  return history.toSorted((a, b) => Number(b.kind === "vermerk") - Number(a.kind === "vermerk")).map(historyEntry);
}

function historyEntry(entry: Data["history"][number]): HistoryEntry {
  const vermerk = entry.kind === "vermerk";
  // Je Betrieb steht eine eigene Anlage EÜR im Verlauf: der Name sagt, welche, auch wenn die Betriebe danach ausgeschaltet sind
  const title = [FORM_LABEL[entry.form], entry.betriebName].filter(Boolean).join(" · ");
  return {
    id: entry.id,
    title: vermerk ? (
      <>
        {title} <Trait>außerhalb von Haben</Trait>
      </>
    ) : (
      title
    ),
    facts: [
      vermerk ? `vermerkt ${formatDateTime(entry.createdAt)}` : `${ELSTER_KIND_LABEL[entry.kind]}${entry.correctsId ? " (Berichtigung)" : ""}`,
      outcomeTicket(entry),
    ],
    error: outcomeError(entry),
    protocolHref: entry.hasPdf ? `/api/protokoll/${entry.id}` : undefined,
    // Beim Vermerk zählt der Tag laut Protokoll, nicht der der Erfassung
    status: vermerk ? { label: "Abgegeben", tone: "ok", detail: entry.filedOn ? formatDate(entry.filedOn) : "" } : outcomeStatus(entry.ok, entry.createdAt),
  };
}
