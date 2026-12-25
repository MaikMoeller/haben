import type { Cents } from "./money.ts";
import { nenntRechnungsnummer, purposeContainsNumber } from "./matching-text.ts";

/**
 * Lastschriften im Bankabgleich (#445): die Sammelgutschrift einer pain.008-Datei auf die Rechnungen aufteilen und eine
 * Rücklastschrift ihrer Lastschrift zuordnen.
 *
 * Die Bank schreibt jeden Sammler (PmtInf mit BtchBookg=true) als eine Summe gut. Ein Auszug im CAMT-Format mit
 * Einzelangaben zerlegt der Import schon in Einzelumsätze mit EndToEndId; die findet der normale Vorschlag. Bleibt eine
 * Summe (CSV-Export, CAMT ohne Einzelangaben), passt sie zum Sammler oder zu allen Sammlern eines Einzugstags derselben
 * Datei.
 *
 * Eine Rückgabe bucht die Bank einzeln, oft mit Entgelt, als Lastschrift auf dem Konto. Sie trägt die EndToEndId der
 * ursprünglichen Lastschrift und einen Grund (Anlage 3 der DK V3.9, Kap. 7.1.7.12 ReturnInformation: Rsn/Cd und
 * AddtlInf mit RETURN, REJECT, REFUND oder RUECKLASTSCHRIFT).
 */

export type DirectDebitState = "eingereicht" | "gutgeschrieben" | "zurueck";

export interface CollectedDirectDebit {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  paymentInfoId: string;
  endToEndId: string;
  mandateReference: string;
  collectionDate: string;
  amount: Cents;
  debtorIban: string;
  /** eingereicht: noch keine Gutschrift zugeordnet; gutgeschrieben: der Rechnung zugeordnet; zurueck: zurückgegeben */
  state: DirectDebitState;
}

export interface DirectDebitTransaction {
  amount: Cents;
  bookingDate: string;
  purpose: string;
  bankReference: string | null;
  endToEndId: string | null;
  /** Buchungstext der Bank, z. B. „Lastschriftrückgabe“ */
  type?: string | null;
  counterpartyIban?: string | null;
}

/** Tage vor dem Einzugstag, ab denen eine Gutschrift zum Sammler passen kann (Wertstellung am Einzugstag, Buchung davor) */
const BEFORE_DAYS = 1;
/** Tage nach dem Einzugstag, bis zu denen eine Gutschrift noch zum Sammler passt */
const AFTER_DAYS = 30;

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000;

/** Ob ein Umsatz dieses Tages die Gutschrift der Lastschrift sein kann */
function creditedInTime(tx: DirectDebitTransaction, item: CollectedDirectDebit): boolean {
  const offset = dayNumber(tx.bookingDate) - dayNumber(item.collectionDate);
  return offset >= -BEFORE_DAYS && offset <= AFTER_DAYS;
}

/** Sammler der Lastschrift und alle Sammler ihres Einzugstags derselben Datei; die MsgId ist der Teil der PmtInfId vor dem letzten Bindestrich (sepa-lastschriften.ts) */
const batchKeys = (i: CollectedDirectDebit) => [`pmtinf|${i.paymentInfoId}`, `tag|${i.paymentInfoId.replace(/-\d+$/, "")}|${i.collectionDate}`] as const;

/**
 * PmtInfIds, die der Umsatz nennen kann, die längste zuerst. Die Bank fügt Abstände in Referenzen ein; „…-1“ steckt auch
 * in „…-10“, deshalb darf keine Ziffer folgen. Nach einem Abstand kann sie zur Kennung gehören („…-1 0“) oder nicht
 * („…-1 2 Posten“): Dann bleiben beide, und der Betrag entscheidet.
 */
function namedBatches(tx: DirectDebitTransaction, items: CollectedDirectDebit[]): string[] {
  const fields = [tx.endToEndId, tx.bankReference, tx.purpose];
  return [...new Set(items.map((i) => i.paymentInfoId))]
    .filter((id) => {
      const pattern = new RegExp(`${[...compact(id)].join("\\s*")}(?!\\d)`, "i");
      return fields.some((field) => pattern.test(field ?? ""));
    })
    .sort((a, b) => b.length - a.length);
}

const sumOf = (group: CollectedDirectDebit[]) => group.reduce((sum, i) => sum + i.amount, 0);
const contains = (group: CollectedDirectDebit[], paymentInfoId: string) => group.some((i) => i.paymentInfoId === paymentInfoId);

/**
 * Lastschriften der Gutschrift: ein Sammler oder alle Sammler eines Einzugstags derselben Datei; null ohne Treffer. Auf
 * mehrere Dateien verteilt haben Sammler oft dieselbe Summe (#2636): Nennt der Umsatz eine PmtInfId, kommt nur eine
 * Gruppe mit diesem Sammler in Frage, passt keine, gibt es keinen Treffer.
 */
export function findDirectDebitBatch(tx: DirectDebitTransaction, items: CollectedDirectDebit[]): CollectedDirectDebit[] | null {
  if (tx.amount <= 0) return null;
  const open = items.filter((i) => i.state === "eingereicht" && creditedInTime(tx, i));
  const groups = new Map<string, CollectedDirectDebit[]>();
  for (const i of open) for (const key of batchKeys(i)) groups.set(key, [...(groups.get(key) ?? []), i]);
  const fits = [...groups.values()].filter((group) => group.length > 1 && sumOf(group) === tx.amount);
  const named = namedBatches(tx, items);
  if (named.length === 0) return fits[0] ?? null;
  return named.flatMap((id) => fits.filter((group) => contains(group, id)))[0] ?? null;
}

/**
 * Gründe der Rückgabe: deutsche Texte aus Anlage 3 der DK V3.9, Kap. 2.2.3.10.3; MD06 aus EPC173-14 v8.1 („Disputed
 * authorized transaction“, Erstattung binnen acht Wochen). Andere Codes erscheinen ohne Text.
 */
const REASONS: Record<string, string> = {
  AC01: "IBAN fehlerhaft",
  AC04: "Konto aufgelöst",
  AC06: "Konto gesperrt",
  AM04: "Rückgabe mangels Deckung",
  AM05: "Doppeleinreichung",
  MD01: "Kein gültiges Mandat",
  MD02: "Die Daten zum Mandat fehlen oder sind nicht korrekt",
  MD06: "Erstattung auf Verlangen des Zahlers",
  MD07: "Kontoinhaber verstorben",
  MS02: "Rückgabe durch den Zahler",
  MS03: "Grund nicht spezifiziert",
  SL01: "Spezifische Dienstleistung der Bank des Zahlers",
};

/** Codes der Rückgabe, die vorkommen: ExternalReturnReason1Code laut Anlage 3 (Kap. 2.2.3.10.3, 7.1.7.12) und EPC173-14 */
const KNOWN_CODES = [
  ...Object.keys(REASONS),
  "AG01",
  "AG02",
  "AM01",
  "AM02",
  "BE01",
  "BE05",
  "FF01",
  "RC01",
  "RR01",
  "RR02",
  "RR03",
  "RR04",
  "DUPL",
  "TECH",
  "FRAD",
  "AGNT",
  "CUTA",
  "UPAY",
  // EPC173-14 v8.1 (Guidance on Reason Codes for SDD R-transactions)
  "AC13",
  "CNOR",
  "DNOR",
  "ED05",
];
const REASON_CODE = new RegExp(`\\b(${KNOWN_CODES.join("|")})\\b`);

export function returnReason(text: string): { code: string; text: string | null } | null {
  const code = REASON_CODE.exec(text.toUpperCase())?.[1];
  return code ? { code, text: REASONS[code] ?? null } : null;
}

/** Hinweis der Bank auf eine Rückgabe im Text des Umsatzes */
const RETURN_WORDS = /r(ü|ue)ck(lastschrift|belastung|gabe)|\bRETURN\b|\bREJECT\b|\bREFUND\b/i;

const compact = (value: string) => value.replace(/\s+/g, "").toUpperCase();

/** Text des Umsatzes ohne Abstände, die die Bank in Referenzen einfügt; je Umsatz nur einmal bilden, er kann lang sein */
const referenceText = (tx: DirectDebitTransaction) => compact([tx.endToEndId ?? "", tx.bankReference ?? "", tx.purpose].join(" "));

/** Ob der Umsatz die EndToEndId der Lastschrift trägt, im eigenen Feld oder im Text */
export const carriesDirectDebitReference = (tx: DirectDebitTransaction, item: CollectedDirectDebit): boolean =>
  referenceText(tx).includes(compact(item.endToEndId));

/**
 * Ob der Eingang die Gutschrift dieser Lastschrift sein kann: Er trägt ihre EndToEndId oder ist die Summe eines Sammlers mit
 * ihr. Anders als in `findDirectDebitBatch` zählt der Stand nicht, die Gutschrift kann längst zugeordnet sein.
 */
export function isDirectDebitCredit(tx: DirectDebitTransaction, item: CollectedDirectDebit, items: CollectedDirectDebit[]): boolean {
  if (tx.amount <= 0) return false;
  if (carriesDirectDebitReference(tx, item)) return true;
  if (!creditedInTime(tx, item)) return false;
  const named = namedBatches(tx, items);
  return batchKeys(item).some((key) => {
    const group = items.filter((i) => batchKeys(i).includes(key));
    return sumOf(group) === tx.amount && (named.length === 0 || named.some((id) => contains(group, id)));
  });
}

/**
 * Gutgeschriebene Lastschriften, die der (negative) Umsatz zurückgeben kann, nach dem stärksten Bezug darin: die EndToEndId
 * oder ein Rückgabetext mit Rechnungsnummer oder Mandatsreferenz. Nur gutgeschriebene: Vorher ist die Rechnung nicht
 * bezahlt, und es gibt nichts wieder zu öffnen.
 */
export function directDebitReturnCandidates(tx: DirectDebitTransaction, items: CollectedDirectDebit[]): CollectedDirectDebit[] {
  if (tx.amount >= 0) return [];
  const looksLikeReturn = RETURN_WORDS.test([tx.purpose, tx.bankReference ?? ""].join(" "));
  const haystack = referenceText(tx);
  const open = items.filter((i) => i.state === "gutgeschrieben" && -tx.amount >= i.amount);
  const byEndToEndId = open.filter((i) => haystack.includes(compact(i.endToEndId)));
  const byText = (key: (i: CollectedDirectDebit) => string) => (looksLikeReturn ? open.filter((i) => haystack.includes(compact(key(i)))) : []);
  // Der stärkste Bezug zuerst; die Mandatsreferenz tragen alle Folgelastschriften eines Mandats und ist nur eindeutig sicher
  return [byEndToEndId, byText((i) => `Rechnung ${i.invoiceNumber}`), byText((i) => i.mandateReference)].find((list) => list.length > 0) ?? [];
}

/** Lastschrift, die der (negative) Umsatz zurückgibt, und das Entgelt der Bank darüber; null ohne sicheren Bezug */
export function findDirectDebitReturn(
  tx: DirectDebitTransaction,
  items: CollectedDirectDebit[],
): { item: CollectedDirectDebit; fee: Cents; reason: ReturnType<typeof returnReason> } | null {
  const [item, ...others] = directDebitReturnCandidates(tx, items);
  if (!item || others.length > 0) return null;
  return { item, fee: -tx.amount - item.amount, reason: returnReason([tx.purpose, tx.bankReference ?? ""].join(" ")) };
}

/** Hinweis auf eine Rückgabe, den nur die Bank schreibt: „Refund“ und „Rückgabe“ stehen auch in eigenen Erstattungen */
const BANK_RETURN_WORDS = /r(ü|ue)ck(lastschrift|belastung)|\bRETURN\b|\bREJECT\b/i;
/** Nur Codes mit Ziffer, wie die Bank sie schreibt: „Tech“ steht auch in Firmennamen */
const BANK_RETURN_CODES = new RegExp(`\\b(${KNOWN_CODES.filter((code) => /\d/.test(code)).join("|")})\\b`);

/** Buchungstext eigener Überweisungen; ihren Zweck schreibt der Nutzer, etwa „Erstattung nach Rücklastschrift“ */
const OWN_TRANSFER = /(ü|ue)berweisung|dauerauftrag/i;

/**
 * Ob die Bank den Abgang als Rückgabe bezeichnet: in ihrem Buchungstext, oder im Verwendungszweck mit einem Grundcode oder
 * neben der EndToEndId. Manche Auszüge nennen als Buchungstext nur „Ausgang“ (DKB), und „Return Rechnung 1“ schreibt auch,
 * wer selbst erstattet.
 */
function namedReturnByBank(tx: DirectDebitTransaction, text: string, item: CollectedDirectDebit): boolean {
  if (RETURN_WORDS.test(tx.type ?? "")) return true;
  if (OWN_TRANSFER.test(tx.type ?? "")) return false;
  return BANK_RETURN_CODES.test(text) || (BANK_RETURN_WORDS.test(text) && carriesDirectDebitReference(tx, item));
}

/** Ob der Umsatz ausdrücklich eine andere Lastschrift nennt: eine aus Haben oder die Referenz eines anderen Programms */
function carriesOtherReference(tx: DirectDebitTransaction, text: string, item: CollectedDirectDebit, items: CollectedDirectDebit[]): boolean {
  const haystack = referenceText(tx);
  if (items.some((i) => i !== item && haystack.includes(compact(i.endToEndId)))) return true;
  const own = compact(item.endToEndId);
  // Im Text kann die Bank die Referenz umbrechen, dann steht hinter EREF nur ihr Anfang
  const named = [compact(tx.endToEndId ?? ""), compact(/\bEREF[+:]\s*(\S+)/i.exec(text)?.[1] ?? "")];
  return named.some((reference) => reference !== "" && !reference.startsWith("NOTPROVIDED") && !reference.startsWith(own) && !own.startsWith(reference));
}

/**
 * Was über den Betrag der Lastschrift hinaus höchstens ohne Klick als Bankentgelt gebucht wird. Der Wert ist gesetzt,
 * eine Vorschrift dafür gibt es nicht: Geht mehr ab, kann etwas anderes darin stecken, und eine Person entscheidet.
 */
export const MAX_AUTOMATIC_RETURN_FEE: Cents = 2_000;

/**
 * Die Rücklastschrift, die Haben ohne Klick buchen darf (#3603), sonst null. Strenger als `findDirectDebitReturn`, das nur
 * vorschlägt: Die Bank nennt den Abgang eine Rückgabe, und er nennt genau eine Lastschrift, mit ihrer EndToEndId oder ihrer
 * ganzen Rechnungsnummer. Die Mandatsreferenz allein reicht nicht, sie steht an jeder Lastschrift des Mandats, auch aus
 * anderen Programmen. Nennt er eine zweite, noch nicht gutgeschriebene, bleibt es beim Vorschlag. Wer vom Konto einzieht,
 * bestimmt den Verwendungszweck selbst; eine fremde IBAN schließt den Abgang deshalb aus. Je nach Bank steht an der Rückgabe
 * die IBAN des Kunden, die eigene (`ownIbans`) oder keine.
 */
export function findUnambiguousDirectDebitReturn(tx: DirectDebitTransaction, items: CollectedDirectDebit[], ownIbans: string[] = []) {
  const found = findDirectDebitReturn(tx, items);
  if (!found || found.fee > MAX_AUTOMATIC_RETURN_FEE) return null;
  const { item } = found;
  if (dayNumber(tx.bookingDate) < dayNumber(item.collectionDate) - BEFORE_DAYS) return null;
  const text = [tx.purpose, tx.bankReference ?? ""].join(" ");
  const iban = compact(tx.counterpartyIban ?? "");
  if (iban !== "" && ![item.debtorIban, ...ownIbans].some((known) => compact(known) === iban)) return null;
  if (!namedReturnByBank(tx, text, item) || carriesOtherReference(tx, text, item, items)) return null;
  const haystack = referenceText(tx);
  // „2026-041-2“ ist eine andere Nummer (`whole`), „AN-2026-041“ ein Angebot (`nenntRechnungsnummer`)
  const namesInvoice = (number: string) => purposeContainsNumber(text, number, "whole") && nenntRechnungsnummer(text, number);
  const named = items.filter((i) => i.state !== "zurueck" && (haystack.includes(compact(i.endToEndId)) || namesInvoice(i.invoiceNumber)));
  return named.length === 1 && named[0] === item ? found : null;
}
