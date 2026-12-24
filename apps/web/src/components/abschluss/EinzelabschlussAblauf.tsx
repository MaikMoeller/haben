import { sperrendePunkte } from "../../lib/jahresabschluss.ts";
import { Ablauf } from "../Ablauf.tsx";
import type { AbschlussDaten } from "./AbschlussAblauf.tsx";

/** Einzelunternehmen haben weder Körperschaftsteuer-Schritt noch Ausschüttung oder Hinterlegung. */
export function EinzelabschlussAblauf({ data }: { data: AbschlussDaten }) {
  const fehler = sperrendePunkte(data).length;
  const erledigt = Boolean(data.ebilanz?.sent || data.ebilanz?.vermerk);
  const schritt = !data.status ? (fehler ? 1 : 2) : !erledigt ? 3 : null;
  const ziel = schritt === 1 ? "issues-heading" : schritt === 2 ? "close-heading" : "ebilanz-heading";
  const text = schritt === 1 ? "Offene Punkte klären" : schritt === 2 ? `${data.year} nach fachlicher Prüfung abschließen` : "E-Bilanz an das Finanzamt senden";
  return (
    <Ablauf
      label="Ablauf des Jahresabschlusses"
      schritte={["Offene Punkte klären", "Abschließen", "E-Bilanz senden"]}
      schritt={schritt}
      satz={
        schritt ? (
          <>
            <span>Nächster Schritt: </span>
            <a href={`#${ziel}`}>{text}</a>
          </>
        ) : (
          "Alle Schritte sind erledigt"
        )
      }
    />
  );
}
