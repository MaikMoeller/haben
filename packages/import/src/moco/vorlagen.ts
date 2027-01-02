import { type Cents, type Millis, type Recurrence, type ServicePeriodMode, TAX_RATES, terminAbStichtag } from "@haben/core";
import { parseImportUnit } from "../csv-import/values.ts";
import { lexToBasisPoints } from "../lexoffice/map.ts";
import { sevPlainText } from "../sevdesk/vorlagen.ts";
import { mocoCents } from "./map.ts";
import type { MocoCompany, MocoProject, MocoRecurringExpense } from "./types.ts";

/*
 * Wiederkehrende Zusatzleistungen aus MOCO (GET /recurring_expenses, https://everii-group.github.io/mocoapp-api-docs/
 * sections/project_recurring_expenses.html) als Vorlagen wiederkehrender Rechnungen, wie die Vorlagen aus FastBill
 * (fastbill/vorlagen.ts). MOCO rechnet alle Zusatzleistungen eines Projekts auf einer Rechnung ab; deshalb wird je
 * Projekt, Intervall, Leistungszeitraum und nächstem Termin eine Vorlage, jede Zusatzleistung eine Position (#2655).
 *
 * Eine Zusatzleistung kennt keinen Steuersatz: Er kommt von der Firma des Projekts (customer_vat). Reverse Charge und
 * innergemeinschaftlich sagen nicht, ob Lieferung oder Leistung, EU oder Drittland; solche Vorlagen legt man von Hand an.
 */

export interface MocoRecurringLine {
  description: string;
  detail: string;
  itemNumber: string;
  quantity: Millis;
  unit: string;
  unitPrice: Cents;
  taxRate: (typeof TAX_RATES)[number];
}

export interface MocoRecurringTemplate {
  name: string;
  intro: string;
  note: string;
  taxTreatment: "regulaer";
  priceMode: "netto";
  lines: MocoRecurringLine[];
  recurrence: Recurrence;
  anchorDay: number;
  nextDate: string;
  endDate: string | null;
  servicePeriod: ServicePeriodMode;
}

/** Eine Vorlage oder der Grund, warum es keine wird; mocoIds sind die Zusatzleistungen darin */
export type MocoRecurringGroup = { mocoIds: string[]; label: string } & (
  | { ok: true; customerId: string; template: MocoRecurringTemplate; hints: string[] }
  | { ok: false; reason: string }
);

const PERIODS: Record<string, Recurrence> = {
  weekly: "P1W",
  biweekly: "P2W",
  monthly: "P1M",
  quarterly: "P3M",
  biannual: "P6M",
  annual: "P1Y",
};

const text = (value: unknown) => (value == null ? "" : String(value).trim());
const date = (value: unknown) => (/^\d{4}-\d{2}-\d{2}/.test(text(value)) ? text(value).slice(0, 10) : "");

const clip = (value: string, max: number, hints: string[], what: string) => {
  if (value.length <= max) return value;
  hints.push(`${what} war länger als ${max} Zeichen und ist gekürzt.`);
  return value.slice(0, max);
};

const projectLabel = (project: MocoProject | undefined, fallback: string) => {
  const name = text(project?.name) || fallback || "Projekt";
  return text(project?.identifier) ? `${name} (${text(project?.identifier)})` : name;
};

const recurrenceOf = (e: MocoRecurringExpense) => (Object.hasOwn(PERIODS, text(e.period)) ? PERIODS[text(e.period)] : undefined);
// Wie im Editor: der Tag des Starts ist der Ankertag, nur der 31. heißt Monatsende
const anchorDayOf = (e: MocoRecurringExpense) => Number((date(e.start_date) || date(e.recur_next_date)).slice(8, 10));

/** Ein Termin in der Vergangenheit erzeugte beim Aktivieren alle Termine seit dann; deshalb zählt der erste ab heute */
const firstDateFrom = (e: MocoRecurringExpense, today: string) => {
  const next = date(e.recur_next_date);
  const recurrence = recurrenceOf(e);
  return next && recurrence ? terminAbStichtag({ nextDate: next, recurrence, anchorDay: anchorDayOf(e) }, today) : next;
};

/** Beendet: Enddatum vorbei, kein Termin mehr oder der erste ab heute nach dem Ende; solche übernimmt Haben nicht */
export const isMocoRecurringEnded = (e: MocoRecurringExpense, today: string) => {
  const finish = date(e.finish_date);
  const next = firstDateFrom(e, today);
  return !next || (finish !== "" && (finish < today || next > finish));
};

/**
 * Leistungszeitraum: Wochen decken sich mit Haben (ab dem Termin bzw. die Tage davor). Bei Monaten rechnen
 * „laufend“ und „vorher“ in Kalendermonaten; das passt nur, wenn der Termin am Monatsersten liegt. Sonst wählt die Person.
 */
function servicePeriodOf(direction: string, recurrence: Recurrence, anchorDay: number, hints: string[]): ServicePeriodMode {
  if (direction !== "forward" && direction !== "backward") return "keiner";
  const weekly = recurrence.endsWith("W");
  if (!weekly && anchorDay !== 1) {
    hints.push("MOCO nennt einen Leistungszeitraum, der nicht am Monatsersten beginnt. Bitte den Leistungszeitraum setzen.");
    return "keiner";
  }
  hints.push(`Leistungszeitraum aus MOCO (${direction === "forward" ? "vorwärts" : "rückwärts"}) übernommen. Prüfen.`);
  return direction === "forward" ? "laufend" : "vorher";
}

function taxRateOf(company: MocoCompany | undefined): { rate: (typeof TAX_RATES)[number] } | { reason: string } {
  const vat = company?.customer_vat;
  if (!vat) return { reason: "MOCO nennt für den Kunden keinen Steuersatz." };
  if (vat.reverse_charge || vat.intra_eu)
    return {
      reason: "Kunde mit Reverse Charge oder innergemeinschaftlich: MOCO sagt nicht, ob Lieferung oder Leistung, EU oder Drittland. Bitte von Hand anlegen.",
    };
  const rate = lexToBasisPoints(Number(text(vat.tax) || "0"));
  if (!(TAX_RATES as readonly number[]).includes(rate)) return { reason: `Steuersatz ${text(vat.tax)} % gibt es in Haben nicht.` };
  return { rate: rate as (typeof TAX_RATES)[number] };
}

function lineOf(e: MocoRecurringExpense, n: number, rate: (typeof TAX_RATES)[number], units: readonly string[], hints: string[]): MocoRecurringLine | string {
  const quantity = Math.round(Number(text(e.quantity)) * 1000);
  if (!Number.isFinite(quantity) || quantity < 1) return `Position ${n}: Menge ${text(e.quantity)} ist nicht übernehmbar.`;
  const exact = Number(text(e.unit_price)) * 100;
  if (Number.isFinite(exact) && Math.abs(exact - Math.round(exact)) > 1e-6)
    hints.push(`Position ${n}: Einzelpreis ${text(e.unit_price)} hat Bruchteile von Cent, auf den Cent gerundet. Preis prüfen.`);
  const unit = parseImportUnit(text(e.unit), units);
  if (!unit.ok) hints.push(`Position ${n}: Einheit „${text(e.unit)}“ kennt Haben nicht, als „Stk.“ übernommen.`);
  return {
    description: clip(text(e.title) || "Zusatzleistung", 500, hints, `Bezeichnung der Position ${n}`),
    detail: clip(sevPlainText(e.description), 2000, hints, `Text der Position ${n}`),
    itemNumber: "",
    quantity,
    unit: unit.ok ? unit.value : "Stk.",
    unitPrice: mocoCents(e.unit_price),
    taxRate: rate,
  };
}

function mapGroup(
  expenses: MocoRecurringExpense[],
  project: MocoProject | undefined,
  company: MocoCompany | undefined,
  units: readonly string[],
  today: string,
): MocoRecurringGroup {
  const first = expenses[0]!;
  const mocoIds = expenses.map((e) => text(e.id));
  const label = projectLabel(project, text(first.project?.name));
  const fail = (reason: string): MocoRecurringGroup => ({ ok: false, mocoIds, label, reason });
  if (!project) return fail("Projekt in MOCO nicht gefunden; prüfe, ob der API-Schlüssel dieses Projekt sehen darf.");
  const customerId = text(project.customer?.id);
  if (!customerId) return fail("Das Projekt hat in MOCO keinen Kunden.");
  const currency = text(first.currency || project.currency).toUpperCase() || "EUR";
  if (currency !== "EUR") return fail(`Währung ${currency}: Haben erzeugt wiederkehrende Rechnungen nur in Euro.`);
  const recurrence = recurrenceOf(first);
  if (!recurrence) return fail(`Intervall „${text(first.period)}“ ist unbekannt. Bitte von Hand anlegen.`);
  const tax = taxRateOf(company);
  if ("reason" in tax) return fail(tax.reason);

  const hints: string[] = [];
  // Wie im Abgleich (moco.md, Steuerarten): 0 % ohne Schalter sagt nicht, ob steuerfrei oder nicht steuerbar
  if (tax.rate === 0) hints.push("MOCO gibt für den Kunden 0 % vor, ohne zu sagen, ob steuerfrei oder nicht steuerbar. Steuerart prüfen.");
  const lines: MocoRecurringLine[] = [];
  for (const [i, e] of expenses.entries()) {
    const line = lineOf(e, i + 1, tax.rate, units, hints);
    if (typeof line === "string") return fail(line);
    lines.push(line);
  }
  const anchorDay = anchorDayOf(first);
  const nextDate = firstDateFrom(first, today);
  const ends = expenses.map((e) => date(e.finish_date));
  const endDate = ends.every((d) => d) ? ends.sort().at(-1)! : null;
  if (new Set(ends).size > 1)
    hints.push(
      endDate
        ? "Die Zusatzleistungen enden in MOCO zu verschiedenen Tagen; die Vorlage endet mit der letzten. Positionen prüfen."
        : "Nicht alle Zusatzleistungen enden in MOCO; die Vorlage hat kein Enddatum. Positionen prüfen.",
    );
  hints.push(
    nextDate === date(first.recur_next_date)
      ? "„Nächste Rechnung am“ ist der nächste Termin der Zusatzleistung in MOCO. Prüfen, wann MOCO zuletzt abgerechnet hat."
      : `Nächster Termin in MOCO ${date(first.recur_next_date)}; „Nächste Rechnung am“ ist der erste Termin ab heute. Prüfen, ob MOCO ihn schon abgerechnet hat.`,
  );
  const servicePeriod = servicePeriodOf(text(first.service_period_direction), recurrence, anchorDay, hints);
  return {
    ok: true,
    mocoIds,
    label,
    customerId,
    hints,
    template: {
      name: clip(label, 200, hints, "Bezeichnung"),
      intro: "",
      note: "",
      taxTreatment: "regulaer",
      priceMode: "netto",
      lines,
      recurrence,
      anchorDay,
      nextDate,
      endDate,
      servicePeriod,
    },
  };
}

/**
 * Bündelt die laufenden, abrechenbaren Zusatzleistungen je Projekt, Intervall, Leistungszeitraum und nächstem Termin.
 * Beendete fehlen in der Antwort; nicht abrechenbare kommen einzeln mit Grund zurück. units: eigene Einheiten aus Haben.
 */
export function mapMocoRecurring(
  expenses: readonly MocoRecurringExpense[],
  projects: ReadonlyMap<string, MocoProject>,
  companies: ReadonlyMap<string, MocoCompany>,
  units: readonly string[] = [],
  today = new Date().toISOString().slice(0, 10),
): MocoRecurringGroup[] {
  const result: MocoRecurringGroup[] = [];
  const groups = new Map<string, MocoRecurringExpense[]>();
  for (const e of expenses) {
    if (isMocoRecurringEnded(e, today)) continue;
    const projectId = text(e.project?.id);
    if (e.billable === false) {
      const label = projectLabel(projects.get(projectId), text(e.project?.name));
      result.push({ ok: false, mocoIds: [text(e.id)], label, reason: `Zusatzleistung „${text(e.title)}“ ist nicht abrechenbar.` });
      continue;
    }
    const key = [projectId, text(e.period), text(e.service_period_direction), date(e.recur_next_date)].join("|");
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  for (const [key, group] of groups) {
    const project = projects.get(key.split("|")[0]!);
    result.push(mapGroup(group, project, companies.get(text(project?.customer?.id)), units, today));
  }
  return result;
}
