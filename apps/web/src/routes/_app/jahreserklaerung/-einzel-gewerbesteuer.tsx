import { useServerFn } from "@tanstack/react-start";
import type { Data } from "../../../components/jahreserklaerung/typen.ts";
import { saveEinzelGewerbesteuerFn } from "../../../server/functions/annual.ts";
import { useGewstAngaben } from "./-gewst-angaben.tsx";
import { Werteblatt } from "./-gewst-werteblatt.tsx";

type Daten = NonNullable<Data["einzelGewerbesteuer"]>;
type Gewinnermittlung = NonNullable<Data["est"]>["gewinnermittlung"];

/**
 * Gewerbesteuer im gewerblichen Einzelunternehmen (#3638): Angaben und Werteblatt. Messbetrag und Gewerbesteuer für die
 * Anlage G stehen darunter bei „Für die Einkommensteuer“. Die Erklärung gibt man in Mein ELSTER ab.
 */
export function EinzelGewerbesteuer({ year, gewinnermittlung, daten }: { year: number; gewinnermittlung: Gewinnermittlung; daten: Daten }) {
  return (
    <section className="card jump-target" id="gewerbesteuer" aria-labelledby="einzel-gewst-heading" style={{ gap: 12 }}>
      <h2 id="einzel-gewst-heading" style={{ margin: 0 }}>
        Gewerbesteuer {year}
      </h2>
      {daten.mehrereBetriebe ? (
        <p className="small" style={{ margin: 0, maxWidth: 760 }}>
          Bei mehreren Betrieben rechnet Haben die Gewerbesteuer nicht: Jeder Gewerbebetrieb hat einen eigenen Gewerbeertrag und einen eigenen Freibetrag.
        </p>
      ) : (
        <Rechnung year={year} bilanz={gewinnermittlung === "bilanz"} daten={daten} />
      )}
    </section>
  );
}

function Rechnung({ year, bilanz, daten }: { year: number; bilanz: boolean; daten: Daten }) {
  const save = useServerFn(saveEinzelGewerbesteuerFn);
  const { eingabe } = useGewstAngaben(year, daten, {
    speichern: (angaben) => save({ data: { year, angaben } }),
    mitMessbetrag: true,
    ohneBescheid: "Dann gilt für Anlage G die Rechnung von Haben.",
  });
  return (
    <>
      <p className="small muted" style={{ margin: 0, maxWidth: 760 }}>
        {bilanz ? "Steuerlicher Gewinn laut Bilanz" : "Gewinn laut Anlage EÜR"}, Hinzurechnung nach § 8 Nr. 1 GewStG{" "}
        {bilanz ? "aus den Salden der Konten" : "aus den Ausgaben der EÜR"}, Kürzungen und Gewerbeverlust wie eingetragen, Freibetrag 24.500 € für natürliche
        Personen. Die Gewerbesteuererklärung gibst du in Mein ELSTER ab.
      </p>
      {eingabe}
      {daten.steuer && (
        <Werteblatt
          year={year}
          s={daten.steuer}
          hebesatz={daten.angaben?.hebesatz}
          vorschlag={!daten.gespeichert}
          gewinnLaut={bilanz ? "Steuerlicher Gewinn laut Bilanz" : undefined}
        />
      )}
    </>
  );
}
