import {
  type Cents,
  kalenderjahr,
  type Millis,
  type Recurrence,
  type ServicePeriodMode,
  TAX_RATES,
  TAX_TREATMENTS,
  type TaxTreatment,
  nextRecurrenceDate,
  terminAbStichtag,
} from "@haben/core";
import { parseImportUnit } from "../csv-import/values.ts";
import { lexDate, lexToBasisPoints, lexToCents } from "./map.ts";
import type { LexRecurringTemplate } from "./types.ts";

/*
 * Serienvorlagen aus Lexware Office (GET /recurring-templates, https://developers.lexware.io/docs/, „Recurring Templates
 * Endpoint“) als Vorlagen von Haben. Sie kommen immer pausiert an (importRecurringPaused), damit in der Übergangszeit
 * nicht Lexware Office und Haben dieselbe Rechnung schicken. Gebaut nach der Doku, noch an keinem echten Konto gelaufen.
 */

export interface LexRecurringLine {
  description: string;
  detail: string;
  itemNumber: string;
  quantity: Millis;
  unit: string;
  /** Netto oder brutto nach priceMode */
  unitPrice: Cents;
  taxRate: (typeof TAX_RATES)[number];
  textAfter: string;
}

export interface LexRecurringMappedTemplate {
  name: string;
  intro: string;
  note: string;
  taxTreatment: TaxTreatment;
  priceMode: "netto" | "brutto";
  lines: LexRecurringLine[];
  recurrence: Recurrence;
  anchorDay: number;
  nextDate: string;
  endDate: string | null;
  servicePeriod: ServicePeriodMode;
}

export type LexRecurringMapped =
  | {
      ok: true;
      template: LexRecurringMappedTemplate;
      contactLexofficeId: string | null;
      /** null: in Lexware Office keins oder eins, das Haben nicht kennt; dann gilt das des Kunden, sonst das der Firma */
      paymentTermDays: number | null;
      hints: string[];
    }
  | { ok: false; reason: string };

export interface LexRecurringOptions {
  /** Eigene Einheiten aus Haben (#748), wie beim CSV-Import */
  units: readonly string[];
  /** Die Firma ist Kleinunternehmer (§ 19 UStG); Lexware Office nennt solche Rechnungen nur „vatfree“ */
  smallBusiness: boolean;
  today: string;
}

type LineItem = NonNullable<LexRecurringTemplate["lineItems"]>[number];
type Settings = NonNullable<LexRecurringTemplate["recurringTemplateSettings"]>;

const INTERVALS = new Map<string, Recurrence>([
  ["WEEKLY", "P1W"],
  ["BIWEEKLY", "P2W"],
  ["MONTHLY", "P1M"],
  ["QUARTERLY", "P3M"],
  ["BIANNUALLY", "P6M"],
  ["ANNUALLY", "P1Y"],
]);

/** Zuordnung wie beim Übernehmen offener Posten (archiv/legacy-import-tax.ts); „vatfree“ behandelt taxTreatmentOf */
const TAX_TYPES = new Map<string, TaxTreatment>([
  ["net", "regulaer"],
  ["gross", "regulaer"],
  ["intraCommunitySupply", "ig_lieferung"],
  ["constructionService13b", "bauleistung_13b"],
  ["externalService13b", "reverse_charge"],
  ["thirdPartyCountryService", "drittland"],
  ["thirdPartyCountryDelivery", "ausfuhr"],
]);

const PAYMENT_TERM_MAX = 120;
const text = (value: string | null | undefined) => value?.trim() ?? "";
/** Für Hinweise: 2031-12-31 → 31.12.2031 */
const germanDate = (date: string) => date.split("-").reverse().join(".");
/** Lexware Office schreibt kursiv als __Text__ (FAQ „Text Formatting“), Haben als _Text_; __Text__ ist dort unterstrichen */
const richText = (value: string | null | undefined) => text(value).replace(/(?<![\p{L}\p{N}_])__(?=[^\s_])(.+?)(?<=[^\s_])__(?![\p{L}\p{N}_])/gsu, "_$1_");
const decimal = (value: number) => String(value).replace(".", ",");

const clip = (value: string, max: number, hints: string[], what: string) => {
  if (value.length <= max) return value;
  hints.push(`${what} war länger als ${max} Zeichen und ist gekürzt.`);
  // Ein halbes Emoji am Ende lehnt Postgres in jsonb ab
  return value.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
};

export const isLexRecurringEnded = (settings: { executionStatus?: string | null } | null | undefined) => settings?.executionStatus === "ENDED";

function taxTreatmentOf(raw: LexRecurringTemplate, smallBusiness: boolean, hints: string[]): { treatment: TaxTreatment } | { reason: string } {
  const type = text(raw.taxConditions?.taxType);
  // distanceSales und electronicServices: Umsatzsteuer eines anderen EU-Staats
  if (text(raw.taxConditions?.taxSubType))
    return { reason: "Fernverkauf oder elektronische Leistung an Privatkunden in der EU (OSS). Bitte von Hand anlegen." };
  const vatfree = smallBusiness ? "kleinunternehmer" : "steuerfrei";
  const treatment = type === "vatfree" ? vatfree : TAX_TYPES.get(type);
  if (!treatment) return { reason: `Steuerart „${type}“ ist nicht eindeutig zuzuordnen. Bitte von Hand anlegen.` };
  const reason = text(raw.taxConditions?.taxTypeNote);
  if (treatment === "steuerfrei")
    hints.push(
      `Umsatzsteuer: in Lexware Office steuerfrei, ${reason ? `Hinweis dort: „${reason}“` : "ohne Grund in den Daten"}. Steuerart und Befreiungsgrund prüfen.`,
    );
  else if (treatment !== "regulaer") hints.push(`Umsatzsteuer: übernommen als „${TAX_TREATMENTS[treatment].kurz}“. Prüfen.`);
  return { treatment };
}

/** Eine Position; ein Text nennt den Grund, warum sie nicht übernehmbar ist */
function lineOf(item: LineItem, n: number, gross: boolean, treatment: TaxTreatment, units: readonly string[], hints: string[]): LexRecurringLine | string {
  const percent = item.unitPrice?.taxRatePercentage;
  if (percent == null) return `Position ${n}: Steuersatz fehlt.`;
  const taxRate = lexToBasisPoints(percent);
  if (!(TAX_RATES as readonly number[]).includes(taxRate)) return `Position ${n}: Steuersatz ${decimal(percent)} % gibt es in Haben nicht.`;
  if (treatment !== "regulaer" && taxRate !== 0) return `Position ${n}: Steuersatz ${decimal(percent)} % und Steuerart widersprechen sich.`;
  if (item.discountPercentage) return `Position ${n}: Rabatt, wiederkehrende Rechnungen in Haben kennen keine Rabatte.`;
  const price = gross ? item.unitPrice?.grossAmount : item.unitPrice?.netAmount;
  if (price == null) return `Position ${n}: Preis fehlt.`;
  // Lexware Office erlaubt bei Preis und Menge vier Nachkommastellen
  const unitPrice = lexToCents(price);
  if (Math.abs(price * 100 - unitPrice) > 1e-6)
    hints.push(`Position ${n}: Einzelpreis ${decimal(price)} hat Bruchteile von Cent, auf den Cent gerundet. Preis prüfen.`);
  const amount = item.quantity ?? 0;
  // 4,0005 × 1000 ergibt als Kommazahl 4000,4999…: vor dem Runden glätten wie lexToCents
  const quantity = Math.round(Number((amount * 1000).toFixed(6)));
  if (quantity < 1) return `Position ${n}: Menge ${decimal(amount)} ist nicht übernehmbar.`;
  if (Math.abs(amount * 1000 - quantity) > 1e-6) hints.push(`Position ${n}: Menge ${decimal(amount)} ist auf drei Nachkommastellen gerundet. Menge prüfen.`);
  const unit = parseImportUnit(text(item.unitName), units);
  if (!unit.ok) hints.push(`Position ${n}: Einheit „${text(item.unitName)}“ kennt Haben nicht, als „Stk.“ übernommen.`);
  return {
    description: clip(text(item.name) || "Position", 500, hints, `Bezeichnung der Position ${n}`),
    detail: clip(richText(item.description), 2000, hints, `Text der Position ${n}`),
    itemNumber: "",
    quantity,
    unit: unit.ok ? unit.value : "Stk.",
    unitPrice,
    taxRate: taxRate as (typeof TAX_RATES)[number],
    textAfter: "",
  };
}

/** Textpositionen werden Textzeilen nach der Position davor; vor der ersten Position gehören sie in die Einleitung */
function linesOf(raw: LexRecurringTemplate, treatment: TaxTreatment, units: readonly string[], hints: string[]) {
  const gross = raw.taxConditions?.taxType === "gross";
  const lines: LexRecurringLine[] = [];
  const intro: string[] = [];
  for (const item of raw.lineItems ?? []) {
    if (item.type === "text") {
      const note = [text(item.name), richText(item.description)].filter(Boolean).join("\n");
      const previous = lines.at(-1);
      if (previous) previous.textAfter = [previous.textAfter, note].filter(Boolean).join("\n");
      else if (note) intro.push(note);
      continue;
    }
    const line = lineOf(item, lines.length + 1, gross, treatment, units, hints);
    if (typeof line === "string") return line;
    lines.push(line);
  }
  if (lines.length === 0) return "Die Vorlage hat keine Positionen.";
  for (const [i, line] of lines.entries()) line.textAfter = clip(line.textAfter, 2000, hints, `Text nach Position ${i + 1}`);
  return { lines, intro };
}

const dayOf = (date: string) => Number(date.slice(8, 10));
const isMonthEnd = (date: string) => new Date(Date.UTC(kalenderjahr(date), Number(date.slice(5, 7)), 0)).getUTCDate() === dayOf(date);

/** Tag, ab dem Haben weiterzählt. Pausiert nennt die API keinen nächsten Termin: dann der nach der letzten Ausführung, sonst der Start */
function baseDate(settings: Settings, recurrence: Recurrence, today: string): string {
  const last = lexDate(settings.lastExecutionDate);
  const start = lexDate(settings.startDate);
  // Der Tag der letzten Ausführung ist schon abgerechnet
  const afterLast = last && nextRecurrenceDate(last, recurrence, anchorOf(last, start));
  // Neu gesetzter Start nach der letzten Ausführung: Vorher ist nichts fällig
  const paused = last && start && start > last ? start : afterLast;
  return lexDate(settings.nextExecutionDate) ?? paused ?? start ?? today;
}

/** Beginnt die Serie am 31. und fällt der Termin auf einen kürzeren Monat, bleibt der 31. der Ankertag */
const anchorOf = (date: string, start: string | null) => (start && isMonthEnd(date) && dayOf(start) > dayOf(date) ? dayOf(start) : dayOf(date));

/** Nächster Termin ab heute: Ein Termin in der Vergangenheit erzeugte beim Aktivieren alle Rechnungen seit dann */
function scheduleOf(settings: Settings, recurrence: Recurrence, today: string, hints: string[]) {
  const next = lexDate(settings.nextExecutionDate);
  const base = baseDate(settings, recurrence, today);
  const anchorDay = anchorOf(base, lexDate(settings.startDate));
  const nextDate = terminAbStichtag({ nextDate: base, recurrence, anchorDay }, today);
  if (!next) hints.push("In Lexware Office pausiert und ohne nächsten Termin. „Nächste Rechnung am“ prüfen.");
  else if (nextDate !== next)
    hints.push(`Nächster Termin in Lexware Office ${germanDate(next)}; „Nächste Rechnung am“ ist der erste Termin ab heute. Prüfen, ob schon abgerechnet ist.`);
  // In Haben heißt nur der 31. Monatsende; wie Lexware Office weiterzählt, sagt die Doku nicht
  if (!recurrence.endsWith("W") && anchorDay < 31 && isMonthEnd(base))
    hints.push(
      `Der Termin liegt am Monatsletzten. Haben rechnet am ${anchorDay}. weiter; für das Monatsende einen Termin am 31. wählen, sobald der Monat einen hat.`,
    );
  return { nextDate, anchorDay };
}

/** Leistungszeitraum: Lexware Office rechnet ihn ab dem Rechnungsdatum oder rückwirkend bis dahin, Haben in Kalendermonaten */
function shippingHint(settings: Settings): string | null {
  const shipping = text(settings.shippingType);
  if (!shipping || shipping === "none") return null;
  if (!shipping.endsWith("period")) return "Lexware Office setzt je Rechnung ein Leistungs- oder Lieferdatum. Leistungszeitraum setzen.";
  const direction = settings.retroactiveInvoice ? "rückwirkend, also für die Zeit vor der Rechnung" : "ab dem Rechnungsdatum";
  return `Lexware Office berechnet den Leistungszeitraum ${direction}. Leistungszeitraum setzen.`;
}

/** Was Haben nicht oder anders übernimmt und deshalb vor dem Aktivieren zu prüfen ist */
function settingHints(raw: LexRecurringTemplate, settings: Settings, nextDate: string, endDate: string | null): string[] {
  const hints: string[] = [];
  // Die API-Doku nennt endDate „the end date of the first recurring invoice“, die Hilfe „Aktiv bis einschließlich“: nennen statt ausschließen
  if (endDate && endDate < nextDate)
    hints.push(
      `Das Enddatum ${germanDate(endDate)} aus Lexware Office liegt vor dem nächsten Termin, die Serie ist wohl abgelaufen. Vorlage löschen oder „Letzte Rechnung bis“ ändern.`,
    );
  else if (endDate) hints.push(`„Letzte Rechnung bis“ ist das Enddatum ${germanDate(endDate)} aus Lexware Office. Prüfen.`);
  if (settings.finalize)
    hints.push(
      "Lexware Office schreibt diese Rechnungen fest und verschickt sie per E-Mail. In Haben entstehen Entwürfe; ändern kannst du das unter „Am Termin“.",
    );
  const shipping = shippingHint(settings);
  if (shipping) hints.push(shipping);
  const skonto = raw.paymentConditions?.paymentDiscountConditions;
  if (skonto?.discountPercentage) hints.push(`Skonto ${decimal(skonto.discountPercentage)} % in ${skonto.discountRange ?? 0} Tagen ist nicht übernommen.`);
  const language = text(raw.language);
  if (language && language !== "de") hints.push(`Sprache in Lexware Office „${language}“. In Haben bestimmt sie der Kontakt.`);
  if (settings.lastExecutionFailed) hints.push("Die letzte Ausführung in Lexware Office ist fehlgeschlagen. Prüfen, ob eine Rechnung fehlt.");
  return hints;
}

/** ok: false nennt den Grund, warum Haben die Vorlage nicht abbilden kann */
export function mapLexRecurring(raw: LexRecurringTemplate, { units, smallBusiness, today }: LexRecurringOptions): LexRecurringMapped {
  const settings = raw.recurringTemplateSettings ?? {};
  const currency = text(raw.totalPrice?.currency).toUpperCase() || "EUR";
  if (currency !== "EUR") return { ok: false, reason: `Währung ${currency}: Haben erzeugt wiederkehrende Rechnungen nur in Euro.` };
  const interval = text(settings.executionInterval);
  const recurrence = INTERVALS.get(interval);
  if (!recurrence) return { ok: false, reason: `Intervall „${interval}“ ist unbekannt. Bitte von Hand anlegen.` };
  if (raw.totalPrice?.totalDiscountAbsolute || raw.totalPrice?.totalDiscountPercentage)
    return { ok: false, reason: "Rabatt auf die Rechnung: wiederkehrende Rechnungen in Haben kennen keine Rabatte." };
  const hints: string[] = [];
  const tax = taxTreatmentOf(raw, smallBusiness, hints);
  if ("reason" in tax) return { ok: false, reason: tax.reason };
  const positions = linesOf(raw, tax.treatment, units, hints);
  if (typeof positions === "string") return { ok: false, reason: positions };
  // Regulär zu 0 % ist in Haben der Nullsteuersatz (Kz 87); Photovoltaik hat in Lexware Office eine eigene Steuerart
  if (tax.treatment === "regulaer" && positions.lines.some((line) => line.taxRate === 0))
    hints.push("Positionen zu 0 % sind in Haben Umsätze zum Nullsteuersatz. Steuerart prüfen.");

  const schedule = scheduleOf(settings, recurrence, today, hints);
  // terminAbStichtag hört nach 1.200 Schritten auf
  if (schedule.nextDate < today) return { ok: false, reason: `Der Termin ${germanDate(schedule.nextDate)} liegt zu weit zurück. Bitte von Hand anlegen.` };
  const endDate = lexDate(settings.endDate);
  hints.push(...settingHints(raw, settings, schedule.nextDate, endDate));
  const term = raw.paymentConditions?.paymentTermDuration ?? null;
  const termFits = term !== null && Number.isInteger(term) && term >= 0 && term <= PAYMENT_TERM_MAX;
  if (term !== null && !termFits) hints.push(`Zahlungsziel ${decimal(term)} Tage kennt Haben nicht; es gilt das des Kunden, sonst das der Firma.`);
  return {
    ok: true,
    contactLexofficeId: text(raw.address?.contactId) || null,
    paymentTermDays: termFits ? term : null,
    hints,
    template: {
      name: clip(text(raw.title) || "Serienvorlage aus Lexware Office", 200, hints, "Bezeichnung"),
      intro: clip([richText(raw.introduction), ...positions.intro].filter(Boolean).join("\n\n"), 2000, hints, "Kopftext"),
      note: clip(richText(raw.remark), 2000, hints, "Fußtext"),
      taxTreatment: tax.treatment,
      priceMode: raw.taxConditions?.taxType === "gross" ? "brutto" : "netto",
      lines: positions.lines,
      recurrence,
      ...schedule,
      endDate,
      servicePeriod: "keiner",
    },
  };
}
