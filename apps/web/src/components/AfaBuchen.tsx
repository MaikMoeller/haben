import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type ReactNode, useState } from "react";
import { afaBuchenTexte, type AfaBuchenStand } from "../lib/offene-afa.ts";
import { useAction } from "../lib/use-action.ts";
import { bookDepreciationFn } from "../server/functions/assets.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";

/**
 * „AfA … buchen“ mit seiner Rückfrage, auf Anlagen und am Fehler der Anlage EÜR (#2884): eine Rückfrage für beide Wege,
 * mit Zahl der Anlagen und Summe der AfA. Gebucht wird wie unter Anlagen über bookDepreciation; danach lädt die Seite neu.
 * `person`: Privatnutzung gibt es nur im Einzelunternehmen und in der GbR. `zuDenAnlagen`: Link zum Prüfen, wo die Rückfrage
 * nicht schon auf den Anlagen steht.
 */
export function useAfaBuchen(stand: AfaBuchenStand, { person, zuDenAnlagen = false }: { person: boolean; zuDenAnlagen?: boolean }) {
  const book = useServerFn(bookDepreciationFn);
  const router = useRouter();
  const [offen, setOffen] = useState(false);
  const { busy, notice, setNotice, run } = useAction();
  const { was, titel, facts } = afaBuchenTexte(stand);
  const { jahr } = stand;

  const buchen = () => {
    void run(async () => {
      const result = await book({ data: jahr });
      await router.invalidate();
      setNotice({ tone: "ok", text: gebuchtText(result, jahr) });
    });
  };

  const rueckfrage: ReactNode = (
    <ConfirmDialog open={offen} title={`${titel}?`} confirmLabel={`${was} buchen`} facts={facts} onConfirm={buchen} onClose={() => setOffen(false)}>
      <AfaFolgen stand={stand} person={person} zuDenAnlagen={zuDenAnlagen} />
    </ConfirmDialog>
  );

  return { titel, busy, notice, oeffnen: () => setOffen(true), rueckfrage };
}

/** Die Folgen des Buchens als Absätze einer Rückfrage, auch beim Jahresabschluss, der die AfA mitbucht (#3545) */
export function AfaFolgen({ stand, person, zuDenAnlagen }: { stand: AfaBuchenStand; person: boolean; zuDenAnlagen: boolean }) {
  const { jahr, anlagen, fahrzeuge } = stand;
  return (
    <>
      {anlagen > 0 && (
        <p>
          Die Abschreibungen {person && "und die Privatnutzung "}für {jahr} werden für {anlagen} {anlagen === 1 ? "Anlage" : "Anlagen"} gebucht und
          festgeschrieben; danach lassen sich Anschaffungskosten, Nutzungsdauer und Abgang in {jahr} nicht mehr ändern.
        </p>
      )}
      {fahrzeuge.length > 0 && (
        <p>
          Die Privatnutzung {jahr} von {fahrzeuge.map((name) => `„${name}“`).join(", ")} wird je Monat gebucht und festgeschrieben; danach lassen sich
          Listenpreis, Antrieb, Satz, Umsatzsteuer, Beginn und „In Haben ab“ nicht mehr ändern.
        </p>
      )}
      {zuDenAnlagen && (
        <p>
          Abgänge, {person && "Privatnutzung, "}Sonder-AfA und IAB-Herabsetzung prüfst du vorher{" "}
          <Link to="/anlagen" search={{ jahr }}>
            unter Anlagen
          </Link>
          .
        </p>
      )}
    </>
  );
}

/** Die Meldung nach dem Buchen: „AfA 2025 für 2 Anlagen und Privatnutzung 2025 für ein Fahrzeug gebucht.“ */
export function gebuchtText(result: { booked: number; vehicles: number }, jahr: number): string {
  const teile = [
    result.booked > 0 && `AfA ${jahr} für ${result.booked} ${result.booked === 1 ? "Anlage" : "Anlagen"}`,
    result.vehicles > 0 && `Privatnutzung ${jahr} für ${result.vehicles} ${result.vehicles === 1 ? "Fahrzeug" : "Fahrzeuge"}`,
  ].filter(Boolean);
  return `${teile.join(" und ")} gebucht.`;
}
