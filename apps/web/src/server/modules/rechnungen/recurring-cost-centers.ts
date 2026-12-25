import type { Tx } from "../../db/index.ts";
import { prepareCostCenterCodes, type CostCenterAssignment } from "../kostenstellen/index.ts";

function hasRecurringCostCenter(lines: readonly CostCenterAssignment[]): boolean {
  return lines.some(({ kost1Id, kost2Id }) => kost1Id || kost2Id);
}

/** Ob eine Position selbst entscheidet, auch „Ohne Kostenstelle“ (null). Ohne Angabe gelten die des Markenprofils (#245). */
export function hatKostenstellenwahl(lines: readonly CostCenterAssignment[]): boolean {
  return lines.some(({ kost1Id, kost2Id }) => kost1Id !== undefined || kost2Id !== undefined);
}

/** Bereits an der Vorlage verwendete archivierte Kostenstellen dürfen dort stehen bleiben. Neue Bezüge brauchen aktive Kostenstellen. */
export async function pruefeVorlagenKostenstellen(tx: Tx, lines: readonly CostCenterAssignment[], bisher: readonly CostCenterAssignment[] = []) {
  if (!hasRecurringCostCenter(lines)) return;
  const bekannteKost1 = new Set(bisher.map(({ kost1Id }) => kost1Id));
  const bekannteKost2 = new Set(bisher.map(({ kost2Id }) => kost2Id));
  const codes = await prepareCostCenterCodes(tx, lines);
  for (const line of lines) {
    codes(line, {
      previous: {
        kost1Id: bekannteKost1.has(line.kost1Id) ? line.kost1Id : null,
        kost2Id: bekannteKost2.has(line.kost2Id) ? line.kost2Id : null,
      },
    });
  }
}
