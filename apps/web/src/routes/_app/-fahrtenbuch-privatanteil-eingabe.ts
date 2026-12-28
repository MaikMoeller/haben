import { amountError, CAR_COST_SHARES, type CarCostShare, type Cents, formatDecimal, formatEuro, parseEuro, type TripLogCosts, ZM_JAHR } from "@haben/core";
import { MAX_COST } from "../../lib/fahrtenbuch.ts";
import type { PrivateUseInput, PrivateUseOverview, PrivateUsePlan, PrivateUsePostingInput } from "../../server/modules/fahrtenbuch/index.ts";

/* Formular „Privatanteil buchen“ (#1092): womit es beginnt, was darin fehlt und was an den Server geht */

type CostField = keyof TripLogCosts;

export interface PrivatanteilEingabe {
  month: number;
  /** Text der Kostenfelder; ein Feld, das noch niemand geändert hat, zeigt die Vorbelegung des Zeitraums */
  costs: Partial<Record<CostField, string>>;
  costShare: CarCostShare;
  /** null: noch nicht gewählt */
  inputVat: boolean | null;
  note: string;
  gbrPartnerNumber: number | undefined;
}

/** Wie viel von AfA und Leasingraten zählt (Elektro- und Hybridautos) */
export const ANSAETZE = CAR_COST_SHARES.map((value) => ({
  value: String(value),
  label: { 10000: "In voller Höhe", 5000: "Zur Hälfte", 2500: "Zu einem Viertel" }[value],
}));

const gueltige = ({ postings }: PrivateUseOverview) => postings.filter((p) => !p.reversedOn);

/** Die Vorsteuer beim Kauf zählt nur mit der AfA einer Anlage und nur, wo Umsatzsteuer anfällt */
export const fragtNachKauf = ({ hasAsset, withVat }: PrivateUseOverview) => hasAsset && withVat;

/** Der gemeinsame Gesellschafter der gebuchten Zeiträume; ohne Buchung oder bei mehreren keiner */
function bisherigerGesellschafter(overview: PrivateUseOverview): number | undefined {
  const nummern = new Set(gueltige(overview).map((p) => p.partnerNumber));
  return nummern.size === 1 ? ([...nummern][0] ?? undefined) : undefined;
}

/** Beginnt mit dem ersten offenen Zeitraum und dem, was sich zwischen den Zeiträumen selten ändert */
export function neuerPrivatanteil(overview: PrivateUseOverview): PrivatanteilEingabe {
  const letzter = gueltige(overview)[0];
  return {
    month: overview.periods[0] ?? ZM_JAHR,
    costs: {},
    costShare: letzter?.costShare ?? 10_000,
    inputVat: overview.inputVat,
    note: "",
    gbrPartnerNumber: bisherigerGesellschafter(overview),
  };
}

/** Zwischen Voranmeldungszeitraum und Jahr beginnen die Kosten neu: Die Beträge des einen passen nicht zum anderen */
export function mitZeitraum(eingabe: PrivatanteilEingabe, month: number): PrivatanteilEingabe {
  return { ...eingabe, month, costs: (month === ZM_JAHR) === (eingabe.month === ZM_JAHR) ? eingabe.costs : {} };
}

/** Ob Leasing, Elektro oder Hybrid eine Rolle spielen: ohne verknüpfte Anlage, mit gekürztem Ansatz oder gebuchten Raten */
export const zeigtSonderfaelle = (eingabe: PrivatanteilEingabe, overview: PrivateUseOverview) =>
  !overview.hasAsset || eingabe.costShare !== 10_000 || gueltige(overview).some((p) => p.leasingWithVat + p.leasingWithoutVat > 0);

/** Beim Jahr die Summe der gebuchten Zeiträume, sonst leer: Was fehlt, etwa das letzte Quartal, kommt von Hand dazu */
export function kostenText({ month, costs }: Pick<PrivatanteilEingabe, "month" | "costs">, feld: CostField, overview: PrivateUseOverview): string {
  const eingegeben = costs[feld];
  if (eingegeben !== undefined || month !== ZM_JAHR) return eingegeben ?? "";
  const summe = gueltige(overview).reduce((s, p) => s + p[feld], 0);
  return summe > 0 ? formatDecimal(summe) : "";
}

/** Leer zählt als 0; null, wenn sich die Eingabe nicht lesen lässt */
function betrag(text: string): Cents | null {
  const cents = text.trim() === "" ? 0 : parseEuro(text);
  return cents !== null && cents >= 0 && cents <= MAX_COST ? cents : null;
}

/** Was unter „Leasing, Elektro und Hybrid“ gesetzt ist, für die Überschrift des eingeklappten Bereichs */
export function sonderfaelleKurz(eingabe: PrivatanteilEingabe, overview: PrivateUseOverview): string {
  const raten = (["leasingWithVat", "leasingWithoutVat"] as const).reduce((s, feld) => s + (betrag(kostenText(eingabe, feld, overview)) ?? 0), 0);
  const ansatz = eingabe.costShare === 10_000 ? undefined : ANSAETZE.find((a) => a.value === String(eingabe.costShare))?.label;
  return [raten > 0 && `Leasingraten ${formatEuro(raten)}`, ansatz].filter(Boolean).join(", ");
}

export function privatanteilFehler(eingabe: PrivatanteilEingabe, overview: PrivateUseOverview) {
  const kosten = (feld: CostField) =>
    betrag(kostenText(eingabe, feld, overview)) === null ? amountError("die Kosten als positiven Betrag", 45_000, { optional: true }) : null;
  return {
    runningWithVat: kosten("runningWithVat"),
    runningWithoutVat: kosten("runningWithoutVat"),
    leasingWithVat: kosten("leasingWithVat"),
    leasingWithoutVat: kosten("leasingWithoutVat"),
    inputVat: fragtNachKauf(overview) && eingabe.inputVat === null ? "Wähl, ob du beim Kauf Vorsteuer gezogen hast." : null,
    note: eingabe.note.trim() === "" ? "Trag ein, woher die Kosten stammen." : null,
    partner: overview.gbrPartners && !eingabe.gbrPartnerNumber ? "Wähle einen Gesellschafter." : null,
  };
}

/** Was der Server zum Rechnen braucht, nach `privatanteilFehler` ohne Fehler */
export function privatanteilRechnung(vehicleId: string, eingabe: PrivatanteilEingabe, overview: PrivateUseOverview): PrivateUseInput {
  const kosten = (feld: CostField) => betrag(kostenText(eingabe, feld, overview)) ?? 0;
  return {
    vehicleId,
    year: overview.year,
    month: eingabe.month,
    costs: {
      runningWithVat: kosten("runningWithVat"),
      runningWithoutVat: kosten("runningWithoutVat"),
      leasingWithVat: kosten("leasingWithVat"),
      leasingWithoutVat: kosten("leasingWithoutVat"),
    },
    costShare: eingabe.costShare,
    inputVat: fragtNachKauf(overview) && eingabe.inputVat === true,
  };
}

/** Die Buchung mit den Beträgen der Rückfrage (`shown`): Hat sich seitdem etwas geändert, lehnt der Server ab */
export function privatanteilBuchung(
  vehicleId: string,
  eingabe: PrivatanteilEingabe,
  overview: PrivateUseOverview,
  shown: PrivateUsePlan["posting"],
): PrivateUsePostingInput {
  const { note, gbrPartnerNumber } = eingabe;
  return {
    ...privatanteilRechnung(vehicleId, eingabe, overview),
    note: note.trim(),
    shown,
    ...(overview.gbrPartners && gbrPartnerNumber ? { gbrPartnerNumber } : {}),
  };
}
