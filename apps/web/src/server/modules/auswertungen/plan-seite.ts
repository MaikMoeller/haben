import { gewinnermittlungImZeitraum, planQuellenGeaendert, wirtschaftsjahrZu, type BwaForm, type PlanSteuerregeln, type PlanVorgaben } from "@haben/core";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { today } from "../../today.ts";
import { kleinunternehmerHistory, loadCompany, wirtschaftsjahrEinstellung } from "../stammdaten/index.ts";
import { planbareJahre, planLaden, type Plan } from "./plan-speicher.ts";
import { planVorschlagen, type PlanVorschlag } from "./plan-vorbelegung.ts";

/*
 * Planungsseite (#1611): der gespeicherte Plan eines Wirtschaftsjahres, sonst der Vorschlag aus der Vorbelegung zum Anlegen.
 */

export interface PlanSeite {
  jahr: number;
  /** Jahre, für die es einen Plan gibt oder sich einer anlegen lässt */
  jahre: number[];
  /** In welchen Zeilen die BWA dieses Jahr zeigt */
  form: BwaForm;
  /** Ob sich für dieses Jahr noch ein Plan anlegen lässt: Sonst ist ein gelöschter endgültig weg */
  planbar: boolean;
  plan: Plan | null;
  /** Was im Planjahr, im laufenden heute, für Umsatz- und Vorsteuer gilt: Danach lassen sich Steuersätze wählen (#3933) */
  steuerregeln: PlanSteuerregeln;
  /** Nur ohne Plan, nur in einem planbaren Jahr und nur für wen ihn anlegen darf: Er nennt auch Beträge aus Entwürfen */
  vorschlag: PlanVorschlag | null;
  /** Nur für den Inhaber und nur bei einem gespeicherten, noch planbaren Plan: Quellen sind seit dem Speichern anders */
  quellenGeaendert: boolean;
}

/** Wirtschaftsjahre, die einen Plan haben oder für die sich einer anlegen lässt */
export async function planJahre(company: Parameters<typeof planbareJahre>[0], q: Db | Tx = db): Promise<number[]> {
  const geplant = await q.select({ jahr: schema.businessPlans.fiscalYear }).from(schema.businessPlans);
  return [...new Set([...planbareJahre(company, today()), ...geplant].map((w) => w.jahr))].sort((a, b) => a - b);
}

export async function planSeite(
  gewaehlt: number | undefined,
  vorgaben: Pick<PlanVorgaben, "verteilung" | "regler" | "reglerJeKostenart">,
  mitVorschlag: boolean,
  q: Db | Tx = db,
): Promise<PlanSeite> {
  const company = await loadCompany(q);
  const jahr = gewaehlt ?? wirtschaftsjahrZu(today(), wirtschaftsjahrEinstellung(company)).jahr;
  const plan = await planLaden(jahr, q);
  const planjahr = planbareJahre(company, today()).find((w) => w.jahr === jahr);
  const zeitraum = plan?.zeitraum ?? planjahr;
  // Ein künftiges Jahr nach seinem Beginn, sonst nach heute: Nur ab heute rechnet die Vorschau mit den Sätzen
  const stichtag = zeitraum && zeitraum.von > today() ? zeitraum.von : today();
  // Gespeicherte Pläne vergleicht nur der Inhaber mit frisch gelesenen Quellen; die Steuerberatung bekommt weder Vorschlag noch Diff.
  const frisch =
    mitVorschlag && planjahr
      ? await planVorschlagen(jahr, plan ? { verteilung: plan.verteilung, regler: plan.regler, reglerJeKostenart: plan.reglerJeKostenart } : vorgaben, q)
      : null;
  return {
    jahr,
    jahre: await planJahre(company, q),
    form: zeitraum && gewinnermittlungImZeitraum(company, zeitraum.von, zeitraum.bis) === "bilanz" ? "form01" : "form43",
    planbar: planjahr !== undefined,
    plan,
    steuerregeln: { kleinunternehmer: (await kleinunternehmerHistory(q))(stichtag), ohneVorsteuerabzug: company.ohneVorsteuerabzug },
    vorschlag: !plan ? frisch : null,
    quellenGeaendert: plan && frisch ? planQuellenGeaendert(plan, frisch.zeilen, frisch.basis) : false,
  };
}
