import { bwaAbweichungText } from "./bwa-ansicht.ts";
import { ergebnisOhneUst, FORM43, type BwaZeileDefinition, type Form43Werte } from "./bwa.ts";
import { FORM01, type Form01Werte } from "./bwa-form01.ts";
import type { BwaForm } from "./bwa-kennzahlen.ts";
import { inPlanZeile, istPlanbar, planForm01, planForm43, planMonate, type PlanKostenart, type PlanWert } from "./bwa-plan.ts";
import { planTeile, type PlanHerkunft, type PlanZeile } from "./bwa-plan-zeilen.ts";
import { bwaZeitraumText, ganzeMonate, kumuliert, type Zeitraum } from "./bwa-zeitraum.ts";
import type { BasisPoints, Cents } from "./money.ts";
import { wirtschaftsjahrZu, type WirtschaftsjahrEinstellung } from "./wirtschaftsjahr.ts";

/*
 * Vergleich der BWA mit dem Plan (#1611), für Seite, Export und MCP gleich: wann es ihn gibt, die Planwerte je Spalte, die
 * Richtung der Abweichung und woraus ein Planbetrag besteht.
 */

/** Was der Vergleich vom gespeicherten Plan braucht */
export interface PlanVergleichsbasis {
  zeitraum: Zeitraum;
  monate: readonly string[];
  zeilen: readonly PlanZeile[];
  werte: readonly PlanWert[];
  /** Zeitraum der Istbeträge, aus denen er vorbelegt ist */
  basis: Zeitraum;
  regler: BasisPoints;
  reglerJeKostenart: Partial<Record<PlanKostenart, BasisPoints>>;
  zeitraumGeaendert: boolean;
}

/**
 * Vergleichbar mit dem Plan der Form 43: Ihr Ergebnis enthält Umsatz- und Vorsteuer, die niemand plant. Die Zeile steht nur im
 * Vergleich mit dem Plan, sonst hätte die Form eine Zeile mehr als die der Steuerberatung.
 */
const ERGEBNIS_OHNE_UST = { key: "ergebnisOhneUst", label: "Ergebnis ohne Umsatzsteuer", art: "ergebnis" } as const;
export type PlanErgebniszeile = (typeof ERGEBNIS_OHNE_UST)["key"];

const BWA_PLAN_FORM43 = "Umsatz- und Vorsteuer sind nicht geplant („–“). Mit dem Plan vergleichbar ist deshalb das Ergebnis ohne Umsatzsteuer.";

const planRegel = (besser: string) => `Über Plan ist bei ${besser} besser, bei Kosten, Aufwand und Steuern schlechter; unter Plan ist es umgekehrt.`;

/** Steht mit Plan neben der Erläuterung der Form: wann eine Abweichung besser ist, denn in der Spalte sagt das nur die Farbe */
export const BWA_PLAN_ERKLAERUNG: Record<BwaForm, string> = {
  // Ohne „Leistungen“: In Form 43 heißt nur die Kostenzeile „Fremdleistungen“ so
  form43: `${BWA_PLAN_FORM43} ${planRegel("Erlösen, Erträgen und Ergebnissen")}`,
  form01: `${planRegel("Erlösen, Erträgen, Leistungen und Ergebnissen")} Verrechnete kalkulatorische Kosten zählen dabei wie Erträge.`,
};

/** Die Zeilen der Form im Vergleich mit dem Plan */
export function bwaZeilenMitPlan(form: BwaForm): readonly BwaZeileDefinition<string, string>[] {
  return form === "form01" ? FORM01 : FORM43.flatMap((d) => (d.key === "ergebnis" ? [ERGEBNIS_OHNE_UST, d] : [d]));
}

/** Betrag einer Zeile, auch des Ergebnisses ohne Umsatzsteuer */
export const bwaZeilenwert = (werte: Form43Werte | Form01Werte, key: string): Cents =>
  key === ERGEBNIS_OHNE_UST.key ? ergebnisOhneUst(werte as Form43Werte) : (werte as Readonly<Record<string, Cents>>)[key]!;

const ENTFAELLT = "Der Vergleich mit dem Plan entfällt:";

/** Warum es für den Zeitraum keinen Vergleich mit dem Plan gibt, als Satz; null, wenn es ihn gibt */
export function planHindernis(zeitraum: Zeitraum, einstellung: WirtschaftsjahrEinstellung, plan: PlanVergleichsbasis | null): string | null {
  const wj = wirtschaftsjahrZu(zeitraum.bis, einstellung);
  if (zeitraum.von < wj.von) return `${ENTFAELLT} Der Zeitraum reicht über mehrere Wirtschaftsjahre, ein Plan gilt für eines.`;
  if (!plan) return `${ENTFAELLT} Für ${wj.bezeichnung} gibt es noch keinen Plan.`;
  // Im Rumpfjahr zählt der Monat der Gründung ab ihrem Tag ganz (planMonate)
  const von = zeitraum.von === plan.zeitraum.von ? plan.monate[0]! : zeitraum.von;
  if (!ganzeMonate({ von, bis: zeitraum.bis })) return `${ENTFAELLT} Er gilt für ganze Monate, der Zeitraum enthält einen angebrochenen.`;
  if (!planMonate(zeitraum).some((monat) => plan.monate.includes(monat))) return `${ENTFAELLT} Er umfasst nur ${bwaZeitraumText(plan.zeitraum)}.`;
  return null;
}

/** Die Planwerte in den Zeilen der Form: im Zeitraum, kumuliert und im ganzen Wirtschaftsjahr */
export function planSpalten(form: BwaForm, { werte }: Pick<PlanVergleichsbasis, "werte">, zeitraum: Zeitraum, einstellung: WirtschaftsjahrEinstellung) {
  const planIn = (z: Zeitraum) => (form === "form01" ? planForm01(werte, z) : planForm43(werte, z));
  return { zeitraum: planIn(zeitraum), kumuliert: planIn(kumuliert(zeitraum, einstellung)), jahr: planIn(wirtschaftsjahrZu(zeitraum.bis, einstellung)) };
}

export interface PlanRichtung {
  text: "Über Plan" | "Unter Plan" | "Im Plan";
  /** Ob die Abweichung das Ergebnis hebt: mehr Erlöse oder weniger Kosten; null im Plan */
  bewertung: "besser" | "schlechter" | null;
}

/** Was eine Zeile der BWA im Vergleich mit dem Plan zusätzlich zeigt; null, wo niemand plant */
export interface BwaPlanWerte {
  richtung: PlanRichtung | null;
  /** „Noch offen im Jahr“: Jahresplan minus Ist kumuliert */
  offen: Cents | null;
}

/** Zeilen beider Formen, in denen mehr besser ist; in allen anderen stehen Kosten */
const MEHR_IST_BESSER: ReadonlySet<string> = new Set([
  ...["erloese", "sonstigeErloese", "summeErloese", ERGEBNIS_OHNE_UST.key],
  ...["umsatzerloese", "eigenleistungen", "gesamtleistung", "rohertrag", "betrieblicherRohertrag", "betriebsergebnis"],
  ...["zinsertrag", "neutralErtrag", "kalkulatorisch", "neutralerErtrag", "ergebnisVorSteuern", "vorlaeufigesErgebnis"],
]);

/** Richtung der Abweichung einer Zeile; null, wenn es weder Ist noch Plan gibt */
export function planRichtung(form: BwaForm, key: string, ist: Cents, plan: Cents): PlanRichtung | null {
  if (!istPlanbar(form, key) || (ist === 0 && plan === 0)) return null;
  if (ist === plan) return { text: "Im Plan", bewertung: null };
  const mehr = ist > plan;
  return { text: mehr ? "Über Plan" : "Unter Plan", bewertung: mehr === MEHR_IST_BESSER.has(key) ? "besser" : "schlechter" };
}

/** Was man zum Vergleich mit dem Plan wissen muss, je ein Satz */
export function planHinweise(
  form: BwaForm,
  zeilen: readonly { key: string; label: string; art: string; betrag: Cents; kumuliert: Cents }[],
  plan: Pick<PlanVergleichsbasis, "zeitraum" | "zeitraumGeaendert">,
): string[] {
  // Form 43 vergleicht das Ergebnis ohne die Zeilen, die niemand plant; in Form 01 stecken sie in den Summen
  const ungeplant = form === "form43" ? [] : zeilen.filter((z) => z.art === "zeile" && !istPlanbar(form, z.key) && (z.betrag !== 0 || z.kumuliert !== 0));
  return [
    ...(plan.zeitraumGeaendert
      ? [
          `Das Wirtschaftsjahr wurde nach dem Anlegen des Plans geändert. Der Plan gilt nur für ${bwaZeitraumText(plan.zeitraum)}; in den übrigen Monaten fehlt er.`,
        ]
      : []),
    ...(ungeplant.length > 0
      ? [`Nicht geplant: ${ungeplant.map((z) => z.label).join(", ")}. Summen und Ergebnisse enthalten das im Ist, aber nicht im Plan.`]
      : []),
  ];
}

/** Bezeichnung je Herkunft für Seite und MCP */
const HERKUNFT_TEXT: Record<PlanHerkunft, string> = {
  vorjahr: "Bisherige Buchungen",
  dauerbeleg: "Dauerbelege",
  wiederkehrend: "Wiederkehrende Rechnungen",
  afa: "Anlagenverzeichnis",
  darlehen: "Darlehen",
  hand: "Von Hand",
};

/** Ein Bestandteil eines Planbetrags */
export interface PlanHerkunftBestandteil {
  /** Woher er kommt, etwa „Bisherige Buchungen 2025, +5,0 %“ */
  herkunft: string;
  /** Der Vertrag, die Anlage oder der Kontakt dahinter, sonst leer */
  bezeichnung: string;
  betrag: Cents;
}

/** Was feststeht, hat keine Basis. Übernommenes Geschätztes folgt beim Text den bisherigen Buchungen mit Zeitraum und Regler. */
function herkunftText({ herkunft, kostenart, basis: basisDerZeile }: PlanZeile, { basis, regler, reglerJeKostenart }: PlanVergleichsbasis): string {
  if (herkunft !== "vorjahr" && basisDerZeile === null) return HERKUNFT_TEXT[herkunft];
  const veraenderung = reglerJeKostenart[kostenart] ?? regler;
  return `${HERKUNFT_TEXT.vorjahr} ${bwaZeitraumText(basis, true)}${veraenderung === 0 ? "" : `, ${bwaAbweichungText(veraenderung)}`}`;
}

/** Woraus die Planbeträge im Zeitraum bestehen, je Zeile der Form die größten zuerst */
export function planHerkunft(form: BwaForm, plan: PlanVergleichsbasis, zeitraum: Zeitraum): Record<string, PlanHerkunftBestandteil[]> {
  const monate = new Set(planMonate(zeitraum));
  const jePlanzeile = new Map<PlanZeile, Cents>();
  for (const { monat, teile } of planTeile(plan.zeilen, plan.monate)) {
    if (monate.has(monat)) for (const { zeile, betrag } of teile) jePlanzeile.set(zeile, (jePlanzeile.get(zeile) ?? 0) + betrag);
  }
  const jeZeile = new Map<string, PlanHerkunftBestandteil[]>();
  for (const [planzeile, summe] of jePlanzeile) {
    const { zeile, betrag } = inPlanZeile(form, planzeile.kostenart, summe);
    jeZeile.set(zeile, [...(jeZeile.get(zeile) ?? []), { herkunft: herkunftText(planzeile, plan), bezeichnung: planzeile.bezeichnung, betrag }]);
  }
  return Object.fromEntries([...jeZeile].map(([zeile, teile]) => [zeile, teile.sort((a, b) => Math.abs(b.betrag) - Math.abs(a.betrag))]));
}
