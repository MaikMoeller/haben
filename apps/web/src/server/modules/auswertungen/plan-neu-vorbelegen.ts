import { planDiff, planEingabeGleich, planNeuVorbelegen, type PlanBearbeitungsStand, type PlanDiff } from "@haben/core";
import { planBearbeitenLaden } from "./plan-bearbeiten.ts";
import { PlanError, planAendern, planSchema, type PlanEingabe } from "./plan-speicher.ts";
import { planVorschlagen } from "./plan-vorbelegung.ts";

export interface PlanNeuVorbelegung {
  plan: PlanBearbeitungsStand;
  diff: PlanDiff;
  andereGewinnermittlung: boolean;
}

/** Frische Vorbelegung mit dem gespeicherten Plan verbinden, ohne sie zu speichern; Hand und Entscheidungen bleiben erhalten. */
export async function planNeuVorbelegung(id: string, jahr: number, version: number): Promise<PlanNeuVorbelegung> {
  const gespeichert = await planBearbeitenLaden(id, jahr, version);
  const frisch = await planVorschlagen(jahr, {
    verteilung: gespeichert.verteilung,
    regler: gespeichert.regler,
    reglerJeKostenart: gespeichert.reglerJeKostenart,
  });
  if (!frisch.basis) throw new PlanError("Eine neue Vorbelegung braucht mindestens einen vollen gebuchten Monat.");
  const plan = planNeuVorbelegen(gespeichert, frisch.zeilen, frisch.basis);
  return { plan, diff: planDiff(gespeichert, plan, gespeichert.monate), andereGewinnermittlung: frisch.andereGewinnermittlung };
}

/** Nur den gerade erneut berechneten und vom Aufrufer gesehenen Vorschau-Stand speichern, niemals still einen anderen. */
export async function planNeuVorbelegungSpeichern(
  actor: string,
  id: string,
  jahr: number,
  version: number,
  vorschau: PlanEingabe,
): Promise<{ version: number }> {
  const eingabe = planSchema.parse(vorschau);
  const aktuell = await planNeuVorbelegung(id, jahr, version);
  if (!planEingabeGleich(aktuell.plan, eingabe)) {
    throw new PlanError("Die Quellen haben sich seit der Vorschau geändert. Lade die Vorschau neu, bevor du speicherst.");
  }
  return planAendern(actor, id, version, eingabe);
}
