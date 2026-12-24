import { formatEuro } from "@haben/core";
import { useServerFn } from "@tanstack/react-start";
import { MeinElsterWerte } from "../../../components/MeinElsterWerte.tsx";
import { TaxReturnCard } from "../../../components/jahreserklaerung/TaxReturnCard.tsx";
import { JAHR_LAEUFT_ID } from "../../../components/jahreserklaerung/TaxYearStatus.tsx";
import { jahresergebnisFakt } from "../../../lib/elster.ts";
import { ScrollTable } from "../../../components/ScrollTable.tsx";
import { Row } from "../../../components/jahreserklaerung/Row.tsx";
import type { Data } from "../../../components/jahreserklaerung/typen.ts";
import { getMeinElsterWerte } from "../../../server/functions/annual.ts";
import { cardIssues, sperrgrund } from "../../../components/jahreserklaerung/TaxReturnIssues.tsx";

const ANLAGE = { gewerbe: "Anlage G", selbstaendig: "Anlage S" } as const;
const EINKUNFTSART = { gewerbe: "Gewerbebetrieb", selbstaendig: "Selbständige Arbeit" } as const;

const HERKUNFT = { bescheid: "laut Bescheid", rechnung: "laut Rechnung von Haben", vorschlag: "laut Vorschlag" } as const;

/**
 * Im Einzelunternehmen: was Haben zur Einkommensteuererklärung beiträgt, der steuerliche Gewinn für Anlage S bzw. G
 * mit Einkunftsart und Tätigkeit (#2739), bei Gewerbebetrieb auch Messbetrag und Gewerbesteuer (#3638). Die Erklärung selbst
 * gibt man in Mein ELSTER ab; die Erweiterung „Haben für Mein ELSTER“ trägt den Gewinn dort ein, auch mit eigener
 * Hersteller-ID, weil Haben die Erklärung nicht sendet. Messbetrag und Gewerbesteuer trägt man selbst ein.
 */
export function EstSection({
  year,
  est,
  gewst,
  laufend,
}: {
  year: number;
  est: NonNullable<Data["est"]>;
  /** Messbetrag und Gewerbesteuer aus dem Werteblatt oder den Bescheiden (#3638) */
  gewst: Data["einzelGewerbesteuer"];
  laufend: boolean;
}) {
  const loadWerte = useServerFn(getMeinElsterWerte);
  const bilanz = est.gewinnermittlung === "bilanz";
  const anlageG = gewst?.anlageG;
  const herkunft = (laut: "bescheid" | "rechnung") => HERKUNFT[laut === "rechnung" && !gewst?.gespeichert ? "vorschlag" : laut];
  // Bei mehreren Betrieben gibt es die Felder für die Bescheide nicht
  const felder = gewst !== null && !gewst.mehrereBetriebe;
  const anlage = est.einkunftsart ? ANLAGE[est.einkunftsart] : "Anlage S oder G";
  const { betriebe } = est;
  const gewinn = bilanz ? "steuerlichen Bilanzgewinn" : "Gewinn";
  const nurGewinn = anlageG
    ? `Haben liefert für ${anlage} den ${gewinn}, den Messbetrag und die Gewerbesteuer, alles andere kommt aus deinen Unterlagen.`
    : `Haben liefert nur den ${gewinn} für ${anlage}, alles andere trägst du in Mein ELSTER ein.`;
  const contribution = {
    tone: "hinweis" as const,
    text: betriebe
      ? "Mit mehreren Betrieben trägst du den Gewinn je Betrieb in Mein ELSTER ein, jeden in die Anlage seiner Einkunftsart; Haben kopiert den Gesamtgewinn nicht."
      : nurGewinn,
  };
  return (
    <TaxReturnCard
      id="est"
      name="Für die Einkommensteuer"
      title="Einkommensteuer"
      // Abgegeben wird sie in Mein ELSTER, und Haben erfährt davon nichts (#2739): „Offen“ wäre geraten
      state={null}
      result={jahresergebnisFakt("euer", est.gewinn)}
      issues={cardIssues([...est.issues, contribution])}
      figures={
        <>
          <ScrollTable className="report-table">
            <tbody>
              {betriebe ? (
                betriebe.map((b) => (
                  <Row key={b.name} label={`${b.einkunftsart ? ANLAGE[b.einkunftsart] : "Anlage S oder G"}: ${b.name}`} value={formatEuro(b.gewinn)} />
                ))
              ) : (
                <>
                  <Row label="Anlage" value={anlage} text />
                  <Row label="Einkunftsart" value={est.einkunftsart ? EINKUNFTSART[est.einkunftsart] : "–"} text />
                  <Row label="Tätigkeit" value={est.taetigkeit || "–"} text />
                </>
              )}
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
              {anlageG && (
                <>
                  <Row label={`Gewerbesteuer-Messbetrag ${herkunft(anlageG.messbetrag.laut)}`} value={formatEuro(anlageG.messbetrag.betrag)} />
                  <Row label={`Tatsächlich zu zahlende Gewerbesteuer ${herkunft(anlageG.gewst.laut)}`} value={formatEuro(anlageG.gewst.betrag)} />
                </>
              )}
            </tbody>
          </ScrollTable>
          {bilanz && est.uebergang > 0 && (
            <p className="small muted">
              Haben berücksichtigt den Übergangsgewinn vollständig im Wechseljahr. Einen Antrag auf Verteilung über zwei oder drei Jahre stellst du in Mein
              ELSTER; Haben verteilt den Betrag nicht.
            </p>
          )}
          {est.einkunftsart === "gewerbe" && (
            <p className="small muted">
              Für die Steuerermäßigung nach § 35 EStG fragt Anlage G nach dem Gewerbesteuer-Messbetrag und der tatsächlich zu zahlenden Gewerbesteuer. Maßgebend
              sind die Bescheide{felder && "; trag sie oben unter Gewerbesteuer ein, sobald sie da sind"}. In Mein ELSTER trägst du beide Werte selbst ein.
            </p>
          )}
        </>
      }
      submission={
        !betriebe && (
          <MeinElsterWerte
            load={() => loadWerte({ data: { form: "est", year } })}
            label={`${anlage} ${year}`}
            sperrgrund={sperrgrund(est.issues)}
            gesperrtDurch={laufend ? JAHR_LAEUFT_ID : undefined}
            menu={[]}
          />
        )
      }
    />
  );
}
