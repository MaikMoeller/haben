import { formatEuro } from "@haben/core";
import { useServerFn } from "@tanstack/react-start";
import { MeinElsterWerte } from "../../../components/MeinElsterWerte.tsx";
import { ScrollTable } from "../../../components/ScrollTable.tsx";
import { Row } from "../../../components/jahreserklaerung/Row.tsx";
import type { Data } from "../../../components/jahreserklaerung/typen.ts";
import { getMeinElsterWerte } from "../../../server/functions/annual.ts";
import { Issues, sperrgrund } from "./-jahr-teile.tsx";

const ANLAGE = { gewerbe: "Anlage G", selbstaendig: "Anlage S" } as const;
const EINKUNFTSART = { gewerbe: "Gewerbebetrieb", selbstaendig: "Selbständige Arbeit" } as const;

/**
 * Im Einzelunternehmen: was Haben zur Einkommensteuererklärung beiträgt, der steuerliche Gewinn für Anlage S bzw. G
 * mit Einkunftsart und Tätigkeit (#2739). Die Erklärung selbst gibt man in Mein ELSTER ab; die Erweiterung „Haben für
 * Mein ELSTER“ trägt die Werte dort ein, auch mit eigener Hersteller-ID, weil Haben die Erklärung nicht sendet.
 */
export function EstSection({ year, est }: { year: number; est: NonNullable<Data["est"]> }) {
  const loadWerte = useServerFn(getMeinElsterWerte);
  const bilanz = est.gewinnermittlung === "bilanz";
  const anlage = est.einkunftsart ? ANLAGE[est.einkunftsart] : "Anlage S oder G";
  return (
    <section className="grid-main jump-target" id="est" aria-labelledby="est-heading">
      <div className="card" style={{ gap: 12 }}>
        <h2 id="est-heading" style={{ margin: 0 }}>
          Für die Einkommensteuer
        </h2>
        <p className="small muted" style={{ margin: 0 }}>
          Die Einkommensteuererklärung gibst du in Mein ELSTER ab. Haben liefert {bilanz ? "den steuerlichen Bilanzgewinn" : "den Gewinn aus der Anlage EÜR"}{" "}
          für {anlage}; alles andere trägst du dort ein.
        </p>
        <Issues issues={est.issues} warnungId="est-warnung" />
        <ScrollTable className="report-table">
          <tbody>
            <Row label="Anlage" value={anlage} text />
            <Row label="Einkunftsart" value={est.einkunftsart ? EINKUNFTSART[est.einkunftsart] : "–"} text />
            <Row label="Tätigkeit" value={est.taetigkeit || "–"} text />
            <Row
              label={bilanz ? (est.gewinn < 0 ? "Steuerlicher Verlust" : "Steuerlicher Gewinn") : est.gewinn < 0 ? "Verlust laut EÜR" : "Gewinn laut EÜR"}
              value={formatEuro(Math.abs(est.gewinn))}
              total
            />
            {bilanz && est.uebergang !== 0 && (
              <Row
                label={est.uebergang < 0 ? "Darin enthaltener Übergangsverlust" : "Darin enthaltener Übergangsgewinn"}
                value={formatEuro(Math.abs(est.uebergang))}
              />
            )}
          </tbody>
        </ScrollTable>
        {bilanz && est.uebergang > 0 && (
          <p className="small muted" style={{ margin: 0 }}>
            Haben berücksichtigt den Übergangsgewinn vollständig im Wechseljahr. Einen Antrag auf Verteilung über zwei oder drei Jahre stellst du in Mein
            ELSTER; Haben verteilt den Betrag nicht.
          </p>
        )}
        {est.einkunftsart === "gewerbe" && (
          <p className="small muted" style={{ margin: 0 }}>
            Für die Steuerermäßigung nach § 35 EStG fragt Anlage G nach dem Gewerbesteuer-Messbetrag und der tatsächlich zu zahlenden Gewerbesteuer. Beide
            stehen in den Bescheiden über den Messbetrag und die Gewerbesteuer; die trägst du in Mein ELSTER selbst ein.
          </p>
        )}
      </div>
      <div className="stack sticky-panel">
        <MeinElsterWerte
          load={() => loadWerte({ data: { form: "est", year } })}
          label={`${anlage} ${year}`}
          sperrgrund={sperrgrund(est.issues, "est-warnung")}
        />
      </div>
    </section>
  );
}
