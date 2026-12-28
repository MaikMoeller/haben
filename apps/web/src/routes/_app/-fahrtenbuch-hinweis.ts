import { isKapitalgesellschaft, type Rechtsform, type TripLogSummary, type VehicleAssignment } from "@haben/core";

/**
 * Wo die Hälfte der Kilometer steuerlich etwas ändert: Über 50 % betrieblich gehört ein privates Fahrzeug zum notwendigen
 * Betriebsvermögen (R 4.2 Abs. 1 Satz 4 EStR); nur dann gilt bei einem betrieblichen die 1-%-Regel (§ 6 Abs. 1 Nr. 4 Satz 2
 * EStG, BMF vom 18.11.2009, Rn. 1). GmbH und UG haben keine Entnahme, dort gilt beides nicht.
 */
export function anteilHinweis(assignment: VehicleAssignment, { total, moreThanHalf }: TripLogSummary, rechtsform: Rechtsform): string | null {
  if (total === 0 || isKapitalgesellschaft(rechtsform)) return null;
  if (assignment === "privat" && moreThanHalf)
    return "In diesem Zeitraum ist mehr als die Hälfte der Kilometer betrieblich. Bleibt das so, gehört das Fahrzeug steuerlich zum Betrieb statt zu deinem Privatvermögen (R 4.2 Abs. 1 EStR); sprich es mit deiner Steuerberatung ab.";
  if (assignment === "betrieblich" && !moreThanHalf)
    return "In diesem Zeitraum ist höchstens die Hälfte der Kilometer betrieblich. Die private Nutzung lässt sich nur dann pauschal nach dem Listenpreis ansetzen (1-%-Regel), wenn es mehr als die Hälfte ist (§ 6 Abs. 1 Nr. 4 Satz 2 EStG).";
  return null;
}
