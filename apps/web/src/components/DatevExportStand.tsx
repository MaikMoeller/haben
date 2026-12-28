import { formatEuro } from "@haben/core";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useId, useState } from "react";
import { formatDate, formatDateTime } from "../lib/format.ts";
import { getDatevExportStand } from "../server/functions/datev-export.ts";
import type { DatevStand } from "../server/modules/auswertungen/index.ts";
import { Accordion } from "./Accordion.tsx";
import { EinklappAbschnitt } from "./firma/EinklappAbschnitt.tsx";
import { BuchungLink } from "./Ledger.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { TrimmedList } from "./TrimmedList.tsx";

/** „1 neue Buchung und 2 Stornos“, leer ohne Änderung */
export const dazugekommenText = ({ neu, stornos }: Pick<DatevStand, "neu" | "stornos">): string =>
  [neu > 0 && `${neu} ${neu === 1 ? "neue Buchung" : "neue Buchungen"}`, stornos > 0 && `${stornos} ${stornos === 1 ? "Storno" : "Stornos"}`]
    .filter(Boolean)
    .join(" und ");

/**
 * Der letzte Export und was danach dazukam. Enthält er nur einen Teil des gewählten Zeitraums (Jahr nach Exporten je Monat),
 * heißt „seitdem“ nichts: Eine Buchung kann vor ihm, aber nach dem Export ihres Monats gekommen sein.
 */
export function exportText(stand: DatevStand | null): string {
  if (!stand) return "Für diesen Zeitraum ist noch kein DATEV-Export festgehalten.";
  const person = stand.person ? ` von ${stand.person}` : "";
  const letzter = `Buchungsstapel zuletzt exportiert am ${formatDateTime(stand.am)} Uhr${person}, ${stand.ganz ? "" : "nur "}mit den Buchungen vom ${formatDate(stand.von)} bis ${formatDate(stand.bis)}.`;
  const dazu = dazugekommenText(stand);
  if (stand.ganz) return `${letzter} Seitdem ${dazu || "hat sich nichts geändert"}.`;
  return `${letzter} ${dazu ? `In bereits exportierte Zeiträume nachgebucht: ${dazu}` : "In bereits exportierte Zeiträume wurde nichts nachgebucht"}.`;
}

/**
 * Unter dem DATEV-Export: wann der Zeitraum zuletzt exportiert wurde und was danach dazukam (#4056), für Inhaber und
 * Steuerberatung gleich. `exporte` zählt die Downloads auf der Seite; jeder lädt den Stand neu.
 */
export function DatevExportStand({ year, period, exporte }: { year: number; period: string; exporte: number }) {
  const { antwort, veraltet } = useDatevExportStand(year, period, exporte);
  const stand = antwort?.stand;
  return (
    <div className={veraltet ? "datev-stand veraltet" : "datev-stand"} aria-busy={veraltet || undefined}>
      {/* Der Satz steht immer im Dokument: Ein Screenreader sagt nur an, was sich danach in ihm ändert */}
      <p className="small muted" aria-live="polite" style={{ margin: 0, minHeight: "1.5em", overflowWrap: "anywhere" }}>
        {stand !== undefined && exportText(stand)}
      </p>
      {antwort && stand === undefined && (
        <NoticeBanner
          notice={{ tone: "danger", text: "Der letzte Export ließ sich nicht laden. Lade die Seite neu, um es noch einmal zu versuchen.", ruhig: true }}
        />
      )}
      {stand && stand.buchungen.length > 0 && <Nachgebucht key={antwort.schluessel} stand={stand} />}
    </div>
  );
}

/** Stand zum Zeitraum, ohne `stand` nach einem Fehler. Bis zur neuen Antwort bleibt der bisherige als `veraltet` stehen, sonst spränge die Seite */
function useDatevExportStand(year: number, period: string, exporte: number) {
  const laden = useServerFn(getDatevExportStand);
  const schluessel = `${year}/${period}`;
  const [antwort, setAntwort] = useState<{ schluessel: string; stand?: DatevStand | null } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `exporte` lädt nach einem Download neu
  useEffect(() => {
    // let: die Antwort zu einem überholten Zeitraum zählt nicht
    let aktuell = true;
    laden({ data: { year, period } }).then(
      (stand) => aktuell && setAntwort({ schluessel, stand }),
      () => aktuell && setAntwort({ schluessel }),
    );
    return () => {
      aktuell = false;
    };
  }, [laden, year, period, schluessel, exporte]);
  return { antwort, veraltet: antwort !== null && antwort.schluessel !== schluessel };
}

function Nachgebucht({ stand }: { stand: DatevStand }) {
  const [offen, setOffen] = useState(false);
  const id = useId();
  const { buchungen } = stand;
  const aeltere = stand.neu + stand.stornos - buchungen.length;
  return (
    <Accordion inKarte>
      <EinklappAbschnitt id={id} titel="Nachträglich gebucht" offen={offen} onOffen={setOffen}>
        {/* Eigener Kasten: Die Zeilen trennt ihre Linie, nicht der Abstand des Abschnitts */}
        <div>
          <TrimmedList
            items={buchungen}
            noun={aeltere > 0 ? "neuesten Buchungen" : "Buchungen"}
            title="Nachträglich gebucht"
            renderItem={(b) => <Buchung key={b.id} buchung={b} />}
          />
        </div>
        {aeltere > 0 && (
          <p className="small muted" style={{ margin: 0 }}>
            Dazu {aeltere} ältere im Journal.
          </p>
        )}
      </EinklappAbschnitt>
    </Accordion>
  );
}

/** Der Betrag bleibt rechts neben einem langen Buchungstext, auch am Handy */
function Buchung({ buchung: b }: { buchung: DatevStand["buchungen"][number] }) {
  return (
    <div className="history-row" style={{ flexWrap: "nowrap" }}>
      <div className="verlauf-betreff">
        <div>
          <BuchungLink id={b.id} date={b.date}>
            {b.description}
          </BuchungLink>
        </div>{" "}
        <span className="small muted">{formatDate(b.date)}</span>
      </div>{" "}
      <span className="amount">{formatEuro(b.betrag)}</span>
    </div>
  );
}
