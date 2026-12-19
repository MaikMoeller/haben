import { type AssetKind, batteryIssue, isKapitalgesellschaft, type PrivateUse, type Rechtsform } from "@haben/core";
import { privateUseRateIssues } from "./asset-methoden.ts";
import type { Asset } from "./assets.ts";

/*
 * Regeln für die Privatnutzung einer Anlage beim Anlegen und Ändern (docs/anlagen.md): Fahrzeuge nach der
 * Listenpreismethode, Fahrräder und E-Bikes nur mit Umsatzsteuer (#530). Die Rechnung steht in @haben/core (private-use.ts).
 */

/**
 * Warum die Privatnutzung so nicht geht, oder null. Nur im Einzelunternehmen: bei Fahrzeugen nach der Listenpreismethode,
 * bei Fahrrädern und E-Bikes unter „Sonstige Transportmittel“; Anhänger und Boote haben keine. Fährt der Gesellschafter
 * einen Wagen der GmbH privat, ist das Arbeitslohn (Sachbezug), keine Entnahme.
 */
export function privateUseProblem(kind: AssetKind, value: PrivateUse, rechtsform: Rechtsform): string | null {
  if (isKapitalgesellschaft(rechtsform)) return "Privatnutzung als Entnahme gibt es nur im Einzelunternehmen.";
  if (value.vehicle === "fahrrad") return kind === "transport" ? null : "Privatnutzung für Fahrräder gibt es nur bei der Art „Sonstige Transportmittel“.";
  return kind === "kfz" ? null : "Privatnutzung nach der Listenpreismethode gibt es nur für Fahrzeuge.";
}

/** Satz und Batterieabschlag beziehen sich auf dieselbe Anschaffung, auch beim Ändern des Datums. */
export function privateUseIssues(
  asset: Pick<Asset, "privateUse" | "acquisitionDate" | "openingDate" | "disposalDate">,
  acquisitionDate = asset.acquisitionDate,
): string[] {
  const { privateUse } = asset;
  if (!privateUse || privateUse.vehicle === "fahrrad") return [];
  const issue = batteryIssue(privateUse, acquisitionDate);
  return issue ? [issue] : privateUseRateIssues(asset, acquisitionDate);
}

export function samePrivateUse(a: PrivateUse | null, b: PrivateUse | null): boolean {
  if (!a || !b) return a === b;
  if (a.vehicle === "fahrrad") return b.vehicle === "fahrrad" && a.listPrice === b.listPrice && a.vat === b.vat && a.withCostDeduction === b.withCostDeduction;
  if (b.vehicle === "fahrrad") return false;
  return (
    a.listPrice === b.listPrice &&
    a.drive === b.drive &&
    a.rate === b.rate &&
    a.vat === b.vat &&
    a.battery?.capacity === b.battery?.capacity &&
    a.battery?.firstRegistrationYear === b.battery?.firstRegistrationYear
  );
}
