import { ratenStand } from "@haben/core";
import { db } from "../../db/index.ts";
import { ratenplaeneFor } from "../rechnungen/index.ts";
import type { OpenPosition } from "./reports.ts";

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * Teilt Posten von Rechnungen mit Ratenzahlung (#4065) auf ihre offenen Raten auf, jede mit eigenem Termin. Die Summe bleibt
 * der offene Betrag, überfällig ist nur, was an Raten fehlt. Am Stichtag `bis` gilt die Vereinbarung, die es da gab.
 */
export async function inRaten(posten: OpenPosition[], today: string, bis?: string): Promise<OpenPosition[]> {
  const plaene = await ratenplaeneFor(
    posten.map((p) => p.id),
    db,
    bis,
  );
  return posten.flatMap((p) => {
    const plan = p.open > 0 ? plaene.get(p.id) : undefined;
    if (!plan) return [p];
    return ratenStand(plan, p.open)
      .filter((r) => r.open > 0)
      .map((r) => ({
        ...p,
        dueDate: r.dueDate,
        gross: r.amount,
        open: r.open,
        daysOverdue: daysBetween(r.dueDate, today),
        rate: { nr: r.nr, von: plan.installments.length },
      }));
  });
}
