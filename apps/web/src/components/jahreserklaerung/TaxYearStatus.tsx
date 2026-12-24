import { filingState } from "../../lib/elster.ts";
import { Status } from "../Status.tsx";
import type { Data } from "./typen.ts";

/** Darauf zeigt jeder Knopf, den nur das laufende Jahr sperrt (`aria-describedby`) */
export const JAHR_LAEUFT_ID = "jahr-laeuft";

/**
 * Die Erklärungen, die es nach Rechtsform und Gewinnermittlung gibt (#2115, #418). Den Gewinn für die Einkommensteuer
 * liefert Haben nur zu; die Erklärung gibt man in Mein ELSTER ab, ihren Stand kennt Haben nicht (#2739).
 */
function taxReturns(data: Data) {
  if (data.kapg) return [data.ust, data.kapg.kst, data.kapg.gewst];
  // Mit eingeschalteten Betrieben ist die Anlage EÜR erst mit der Abgabe jedes Betriebs erledigt (#484)
  return data.gewinnermittlung === "bilanz" ? [data.ust] : [data.ust, ...(data.euer.betriebe ?? [data.euer])];
}

/** Status der ganzen Seite neben dem Titel (DESIGN.md › Seitenkopf): einmal statt an jeder Erklärung */
export function TaxYearStatus({ data }: { data: Data }) {
  if (data.laufend) {
    return (
      <span id={JAHR_LAEUFT_ID}>
        <Status detail={`Abgabe ab 01.01.${data.year + 1}`} inline>
          Läuft noch
        </Status>
      </span>
    );
  }
  const gewst = data.gbrGewerbesteuer;
  if (
    gewst &&
    (!gewst.gespeichert || gewst.steuer?.erklaerungsgruende.length) &&
    !data.history.some((h) => h.form === "gewst" && (h.kind === "vermerk" || h.kind === "send") && h.ok)
  )
    return null;
  if (!taxReturns(data).every((taxReturn) => filingState(taxReturn).done)) return null;
  // Ob Feststellungs- und Einkommensteuererklärung abgegeben sind, erfährt Haben nicht, im Einzelunternehmen auch nicht bei der
  // Gewerbesteuer (#3638). Ohne geprüfte Angaben und bei mehreren Betrieben kann sie trotzdem nötig sein
  const einzelGewst = data.einzelGewerbesteuer;
  const gewstPflicht = einzelGewst && (!einzelGewst.gespeichert || !einzelGewst.steuer || einzelGewst.steuer.erklaerungsgruende.length > 0);
  const detail = data.gbr ? "ohne Feststellung" : data.est ? (gewstPflicht ? "ohne Einkommen- und Gewerbesteuer" : "ohne Einkommensteuer") : undefined;
  return (
    <Status tone="ok" inline detail={detail}>
      Alle abgegeben
    </Status>
  );
}
