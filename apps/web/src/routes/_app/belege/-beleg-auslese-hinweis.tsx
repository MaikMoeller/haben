import type { ReactNode } from "react";
import { Icon } from "../../../components/Icon.tsx";
import { KI_NICHT_BEREIT, KI_NICHT_BEREIT_KURZ } from "../../../lib/belegauslesung.ts";
import { umUhrzeit } from "../../../lib/format.ts";
import type { Detail } from "./-beleg-vorschau.tsx";

/** Meldung der Auslesung über dem Formular: Fehler, Warnung oder, solange der KI-Dienst nur nicht bereit ist, ein Hinweis (#3219) */
export function AusleseHinweis({
  text,
  status,
  naechsterVersuch,
  aktion,
}: {
  text: string;
  status: Detail["document"]["extractionStatus"];
  naechsterVersuch: Detail["naechsterVersuch"];
  /** Knopf rechts neben dem Text */
  aktion?: ReactNode;
}) {
  const nichtBereit = status === "fehler" && text === KI_NICHT_BEREIT;
  const ton = nichtBereit ? " banner-info" : status === "fehler" ? " banner-danger" : "";
  return (
    <div className={`banner${ton}${aktion ? " banner-aktion" : ""}`} role="status">
      <Icon name={nichtBereit ? "info" : "alert"} />
      <span>
        {nichtBereit && naechsterVersuch ? KI_NICHT_BEREIT_KURZ : text}
        {/* Nach einem vorübergehenden Fehler (#3627) */}
        {naechsterVersuch &&
          ` Haben liest den Beleg ${umUhrzeit(naechsterVersuch.at)} erneut aus (Versuch ${naechsterVersuch.attempt} von ${naechsterVersuch.of}).`}
      </span>
      {aktion}
    </div>
  );
}
