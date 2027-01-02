import { planHandMonat, planMitRegler, type BasisPoints, type Cents, type PlanBearbeitungsStand, type PlanKostenart } from "@haben/core";
import { GEAENDERT, PlanError, planAendern, planLaden, type Plan } from "./plan-speicher.ts";

/** Gespeicherten Plan in der vom Aufrufer gesehenen Version laden; interne gemeinsame Grundlage der Bearbeitungsmodule. */
export async function planBearbeitenLaden(id: string, jahr: number, version: number): Promise<Plan> {
  const plan = await planLaden(jahr);
  if (!plan || plan.id !== id || plan.version !== version) throw new PlanError(GEAENDERT);
  if (plan.zeitraumGeaendert) {
    throw new PlanError("Das Wirtschaftsjahr hat sich seit dem Anlegen geändert. Lade die Seite neu und prüfe den Plan.");
  }
  return plan;
}

const standVon = (plan: Plan): PlanBearbeitungsStand => ({
  basis: plan.basis,
  verteilung: plan.verteilung,
  regler: plan.regler,
  reglerJeKostenart: plan.reglerJeKostenart,
  zeilen: plan.zeilen,
});

/** Einen Monatswert genau einer Kostenart von Hand setzen; null nimmt ihn zur Vorbelegung zurück. */
export async function planMonatAendern(
  actor: string,
  id: string,
  jahr: number,
  version: number,
  kostenart: PlanKostenart,
  monat: string,
  betrag: Cents | null,
): Promise<{ version: number }> {
  const plan = await planBearbeitenLaden(id, jahr, version);
  const index = plan.monate.indexOf(monat);
  if (index < 0) throw new PlanError("Monat liegt nicht im Wirtschaftsjahr.");
  const stand = standVon(plan);
  return planAendern(actor, id, version, {
    ...stand,
    zeilen: planHandMonat(stand.zeilen, kostenart, plan.monate, index, betrag),
  });
}

/** Den Regler genau einer Kostenart setzen und nur deren geschätzte und übernommene Werte neu rechnen. */
export async function planReglerAendern(
  actor: string,
  id: string,
  jahr: number,
  version: number,
  kostenart: PlanKostenart,
  regler: BasisPoints,
): Promise<{ version: number }> {
  const plan = await planBearbeitenLaden(id, jahr, version);
  return planAendern(actor, id, version, planMitRegler(standVon(plan), kostenart, regler));
}
