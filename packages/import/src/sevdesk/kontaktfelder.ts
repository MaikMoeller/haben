import { compactIban, isValidIban, parsePercent, type SkontoStufe, skontoStufeSchema } from "@haben/core";
import { LEITWEG_ID_FORM } from "../leitweg-id.ts";
import { sevNumber } from "./map.ts";
import type { SevContact } from "./types.ts";
import { sevContactDetailsSchema, type SevContactWithDetails } from "./types-zusatzdaten.ts";

/*
 * Weitere Felder am Kontakt (#3629, Felder laut OpenAPI https://api.sevdesk.de/openapi.yaml). `buyerReference` ist in
 * sevDesk eine allgemeine Käuferreferenz; als Leitweg-ID füllt sie nur ein leeres Feld in Haben, wie beim Umzug aus FastBill
 * (fastbill/kunden.ts), und nur in der Form einer Leitweg-ID: Mit Leitweg-ID schlägt Haben XRechnung vor (lib/invoice.ts),
 * und am echten Konto standen dort nur Werte wie „9“. Zahlungsziel (#2585), Skonto und IBAN füllen ebenso nur leere Felder und
 * nur mit Werten, die auch das Kontaktformular annimmt (#3773). Behörde, Rabatt und BIC haben am Kontakt in Haben kein Feld;
 * die Mandatsreferenz kommt nur ins Archiv. Alle stehen mit der Antwort im Archiv und im Jahresexport. Ein SEPA-Mandat
 * entsteht nicht: sevDesk nennt kein Datum der Unterschrift.
 */

/** Wie im Kontaktformular (contactSchema): höchstens 46 Zeichen */
const MAX_LEITWEG_ID = 46;
/** Wie im Kontaktformular (contactSchema): Zahlungsziel von 0 bis 120 Tagen */
const MAX_ZAHLUNGSZIEL = 120;

/** Grund, warum Haben „umsatzsteuerbefreit“ nicht übernimmt; der Abruf nennt ihn, solange der Kontakt keine Vorgabe hat */
export const SEV_EXEMPT_VAT_HINT =
  "in sevDesk umsatzsteuerbefreit; sevDesk nennt nicht, warum (etwa eine Befreiung nach § 4 UStG, eine Ausfuhr, Reverse Charge nach § 13b UStG oder Kleinunternehmer nach § 19 UStG). Umsatzsteuer am Kontakt selbst wählen";

const text = (value: string | number | boolean | null | undefined) => (value == null ? "" : String(value).trim());

/** sevDesk schreibt Wahrheitswerte als "1"/"0", in der OpenAPI als "true"/"false" */
export function sevFlag(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

/** Zahl in deutscher Schreibweise ohne Nullen am Ende („2,5“) */
const german = (value: string | number | null | undefined) => String(sevNumber(value)).replace(".", ",");

/** Ganze Tage, auch als „14.00“ oder „14,0“; sonst null */
const wholeDays = (value: string) => (/^\d+(?:[.,]0+)?$/.test(value) ? Number.parseInt(value, 10) : null);

/**
 * Zahlungsziel an Kontakt (defaultTimeToPay) oder Vorlage (timeToPay): days ist null, wenn sevDesk keins nennt oder Haben es
 * nicht annimmt; dann steht in rejected, was sevDesk nennt.
 */
export function readPaymentTerm(value: string | number | null | undefined): { days: number | null; rejected: string | null } {
  const term = text(value);
  const days = wholeDays(term);
  if (days !== null && days <= MAX_ZAHLUNGSZIEL) return { days, rejected: null };
  return { days: null, rejected: term ? term.replace(".", ",") : null };
}

export interface SevContactDetails {
  sevdeskId: string;
  /** Leer, wenn sevDesk keine nennt oder die Käuferreferenz keine Leitweg-ID ist */
  leitwegId: string;
  /** In Tagen, 0 heißt sofort fällig; null, wenn sevDesk keins nennt oder das Kontaktformular es nicht annimmt */
  zahlungsziel: number | null;
  /** Eine Stufe; null, wenn sevDesk keine nennt oder das Kontaktformular sie nicht annimmt */
  skonto: SkontoStufe | null;
  /** Ohne Leerzeichen; leer, wenn sevDesk keine nennt oder sie nicht stimmt */
  iban: string;
  /** Was Haben nicht übernimmt, mit Grund; der Abruf nennt es nur, solange das Feld in Haben leer ist */
  problems: { leitwegId?: string; steuerfrei?: string; zahlungsziel?: string; skonto?: string; iban?: string };
  /** Angaben, die Haben nur archiviert, für den Jahresexport; leere fallen weg */
  archiveOnly: { name: string; value: string }[];
}

/** Liest die Felder aus der Antwort von GET /Contact; der Client prüft nur die übrigen */
export function mapSevContactDetails(raw: SevContact): SevContactDetails {
  const c = sevContactDetailsSchema.parse(raw);
  const buyerReference = text(c.buyerReference);
  const problems: SevContactDetails["problems"] = {};
  const valid = buyerReference.length <= MAX_LEITWEG_ID && LEITWEG_ID_FORM.test(buyerReference);
  if (buyerReference && buyerReference.length > MAX_LEITWEG_ID) problems.leitwegId = `Leitweg-ID: höchstens ${MAX_LEITWEG_ID} Zeichen`;
  else if (buyerReference && !valid) problems.leitwegId = `Käuferreferenz „${buyerReference}“ ist keine Leitweg-ID, nur im Archiv`;
  if (sevFlag(c.exemptVat)) problems.steuerfrei = SEV_EXEMPT_VAT_HINT;
  const term = readPaymentTerm(c.defaultTimeToPay);
  if (term.rejected !== null) problems.zahlungsziel = `Zahlungsziel ${term.rejected} Tage: Haben nimmt ganze Tage von 0 bis ${MAX_ZAHLUNGSZIEL}, nur im Archiv`;
  const skonto = readSkonto(c);
  if (skonto.problem) problems.skonto = skonto.problem;
  const iban = compactIban(text(c.bankAccount));
  const validIban = iban !== "" && isValidIban(iban);
  if (iban && !validIban) problems.iban = `IBAN „${text(c.bankAccount)}“ stimmt nicht (Prüfziffer oder Länge), nur im Archiv`;
  return {
    sevdeskId: String(c.id),
    leitwegId: valid ? buyerReference : "",
    zahlungsziel: term.days,
    skonto: skonto.stufe,
    iban: validIban ? iban : "",
    problems,
    archiveOnly: sevContactArchiveFields(c),
  };
}

/** Skonto als eine Stufe in Basispunkten; ohne Satz gibt es keins, auch wenn sevDesk eine Frist nennt */
function readSkonto(c: SevContactWithDetails): { stufe: SkontoStufe | null; problem?: string } {
  const percent = text(c.defaultCashbackPercent);
  const time = text(c.defaultCashbackTime);
  const basisPoints = parsePercent(percent);
  if (!percent || basisPoints === 0) return { stufe: null };
  const nurArchiv = (grund: string) => ({
    stufe: null,
    problem: `Skonto ${percent.replace(".", ",")} %${time ? ` in ${time} Tagen` : ""}: ${grund}, nur im Archiv`,
  });
  if (basisPoints === null) return nurArchiv("kein Satz mit höchstens zwei Nachkommastellen");
  if (!time || time === "0") return nurArchiv("sevDesk nennt keine Frist");
  const days = wholeDays(time);
  if (days === null) return nurArchiv("keine Frist in ganzen Tagen");
  const stufe = skontoStufeSchema.safeParse({ days, percent: basisPoints });
  return stufe.success ? { stufe: stufe.data } : nurArchiv(stufe.error.issues[0]!.message);
}

/** Felder des Kontakts, die Haben archiviert, als Name und Wert; auch die Käuferreferenz, wie sevDesk sie führt */
export function sevContactArchiveFields(raw: SevContact | SevContactWithDetails): { name: string; value: string }[] {
  const c = sevContactDetailsSchema.parse(raw);
  const fields: { name: string; value: string }[] = [];
  const add = (name: string, value: string) => {
    if (value) fields.push({ name, value });
  };
  add("Käuferreferenz", text(c.buyerReference));
  if (sevFlag(c.governmentAgency)) add("Behörde", "ja");
  const timeToPay = text(c.defaultTimeToPay);
  if (timeToPay) add("Zahlungsziel", `${german(timeToPay)} Tage`);
  const discount = text(c.defaultDiscountAmount);
  if (discount && sevNumber(discount) !== 0) add("Rabatt", sevFlag(c.defaultDiscountPercentage) ? `${german(discount)} %` : `${german(discount)} €`);
  const cashbackPercent = text(c.defaultCashbackPercent);
  const cashbackTime = text(c.defaultCashbackTime);
  if (cashbackPercent && sevNumber(cashbackPercent) !== 0)
    add("Skonto", cashbackTime ? `${german(cashbackPercent)} % in ${german(cashbackTime)} Tagen` : `${german(cashbackPercent)} %`);
  if (sevFlag(c.exemptVat)) add("Umsatzsteuerbefreit", "ja");
  add("IBAN", text(c.bankAccount));
  add("BIC", text(c.bankNumber));
  add("Mandatsreferenz", text(c.mandateReference));
  return fields;
}
