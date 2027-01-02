import {
  planHerkunft,
  planHindernis,
  planSpalten,
  wirtschaftsjahrZu,
  type BwaForm,
  type PlanHerkunftBestandteil,
  type WirtschaftsjahrEinstellung,
  type Zeitraum,
} from "@haben/core";
import type { Db, Tx } from "../../db/index.ts";
import { planLaden, type Plan } from "./plan-speicher.ts";

/* Der gespeicherte Plan als Vergleich in der BWA (#1611); gerechnet wird in packages/core/src/bwa-plan-vergleich.ts */

/** Was die BWA im Vergleich mit dem Plan neben den Zeilen zeigt */
export interface BwaPlan {
  /** Was zu beachten ist, etwa nicht geplante Beträge in den Summen */
  hinweise: string[];
  /** Je Zeile, woraus ihr Planbetrag im Zeitraum besteht */
  herkunft: Record<string, PlanHerkunftBestandteil[]>;
}

export interface PlanVergleich extends ReturnType<typeof planSpalten> {
  plan: Plan;
  herkunft: BwaPlan["herkunft"];
}

/** Die Planwerte zum Zeitraum oder der Satz, warum es sie nicht gibt */
export async function planVergleich(
  form: BwaForm,
  zeitraum: Zeitraum,
  einstellung: WirtschaftsjahrEinstellung,
  q: Db | Tx,
): Promise<PlanVergleich | { hindernis: string }> {
  const plan = await planLaden(wirtschaftsjahrZu(zeitraum.bis, einstellung).jahr, q);
  const hindernis = planHindernis(zeitraum, einstellung, plan);
  if (hindernis !== null) return { hindernis };
  // Ohne Plan gibt es immer ein Hindernis
  return { plan: plan!, herkunft: planHerkunft(form, plan!, zeitraum), ...planSpalten(form, plan!, zeitraum, einstellung) };
}
