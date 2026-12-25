import type { Cents } from "@haben/core";
import { lexToCents } from "../lexoffice/map.ts";
import { refId, sevNumber } from "./map.ts";
import { sevFlag } from "./kontaktfelder.ts";
import type { SevContactTimeTracking, SevTextTemplate } from "./types-zusatzdaten.ts";
import { sevPlaceholders, sevPlainText } from "./vorlagen.ts";

/*
 * Zeiten und Textvorlagen aus sevDesk (#3629): Die Antworten bleiben unverändert in sevdesk_list_snapshots, diese
 * Funktionen lesen sie für den Jahresexport und Kopf- und Fußtexte für die Übernahme als Textbausteine (#3775). Aufbau
 * belegt am echten Konto (Version 1.0, test-fixtures/sevdesk/buchhaltung-1.0/zeiten-textvorlagen.json).
 */

export interface SevTimeEntry {
  externalId: string;
  /** Kalendertag von `date`, wie sevDesk ihn in deutscher Zeit schreibt; null, wenn unlesbar */
  date: string | null;
  contactId: string | null;
  userId: string | null;
  /** `quantity` ist in Stunden; auf ganze Minuten gerundet */
  minutes: number;
  billable: boolean;
  /** Abgerechnet am (`usedAt`), Kalendertag; null = offen */
  usedAt: string | null;
  status: string;
  hourlyNet: Cents;
  sumNet: Cents;
  sumGross: Cents;
  taxRate: string;
  description: string;
}

const day = (value: string | null | undefined) => /^\d{4}-\d{2}-\d{2}/.exec(value ?? "")?.[0] ?? null;

export function mapSevTimeTracking(raw: SevContactTimeTracking): SevTimeEntry {
  return {
    externalId: String(raw.id),
    date: day(raw.date),
    contactId: raw.contact?.objectName === "Contact" ? refId(raw.contact) : null,
    userId: refId(raw.employee),
    minutes: Math.round(sevNumber(raw.quantity) * 60),
    billable: sevFlag(raw.billable),
    usedAt: day(raw.usedAt),
    status: raw.status == null ? "" : String(raw.status),
    hourlyNet: lexToCents(sevNumber(raw.hourlyNet)),
    sumNet: lexToCents(sevNumber(raw.sumNet)),
    sumGross: lexToCents(sevNumber(raw.sumGross)),
    taxRate: raw.taxRate == null ? "" : String(raw.taxRate),
    description: raw.description?.trim() ?? "",
  };
}

/** Belegarten der Textvorlagen, wie sevDesk sie im Feld `objectType` kürzt */
const OBJECT_TYPES: Record<string, string> = {
  ALL: "alle",
  RE: "Rechnung",
  AN: "Angebot",
  AB: "Auftragsbestätigung",
  LI: "Lieferschein",
  GU: "Gutschrift",
  MA: "Mahnung",
  PAYMENT_CONFIRMATION: "Zahlungsbestätigung",
};

const TEXT_TYPES: Record<string, string> = { HEAD: "Kopftext", FOOT: "Fußtext", TEXT: "Text", SIGNATURE: "Signatur" };

const CATEGORIES: Record<string, string> = { DOCUMENT: "Beleg", MAIL: "E-Mail" };

export interface SevTextTemplateRow {
  externalId: string;
  name: string;
  /** Belegart, etwa „Rechnung“; unbekannte Kürzel bleiben, wie sevDesk sie schreibt */
  objectType: string;
  textType: string;
  category: string;
  /** Vorgabe für die Belegart */
  main: boolean;
  /** Ohne HTML, für den Export lesbar; das HTML steht daneben */
  text: string;
  html: string;
}

/** Nur eigene Einträge: Ein Kürzel wie „constructor“ träfe sonst Object.prototype */
const known = <T>(labels: Record<string, T>, value: string | null | undefined): T | undefined =>
  value && Object.hasOwn(labels, value) ? labels[value] : undefined;

export function mapSevTextTemplate(raw: SevTextTemplate): SevTextTemplateRow {
  const label = (labels: Record<string, string>, value: string | null | undefined) => known(labels, value) ?? value ?? "";
  return {
    externalId: String(raw.id),
    name: raw.name?.trim() ?? "",
    objectType: label(OBJECT_TYPES, raw.objectType),
    textType: label(TEXT_TYPES, raw.textType),
    category: label(CATEGORIES, raw.category),
    main: sevFlag(raw.main),
    text: sevPlainText(raw.text),
    html: raw.text ?? "",
  };
}

/** Kopf- oder Fußtext eines Belegs aus sevDesk, wie Haben ihn als Textbaustein anlegt (#3775) */
export interface SevDocumentText extends Pick<SevTextTemplateRow, "externalId" | "name" | "objectType" | "main" | "text"> {
  kind: "kopf" | "fuss";
  /** Platzhalter von sevDesk wie [%KONTAKTPERSON%], in der Reihenfolge ihres ersten Vorkommens; sie bleiben als Text stehen */
  placeholders: string[];
}

const DOCUMENT_TEXT_KINDS: Record<string, SevDocumentText["kind"]> = { HEAD: "kopf", FOOT: "fuss" };

/** Nur Kopf- und Fußtexte für Belege; null bei Vorlagen für E-Mails, Signaturen und unbekannten Arten */
export function mapSevDocumentText(raw: SevTextTemplate): SevDocumentText | null {
  const kind = raw.category === "DOCUMENT" ? known(DOCUMENT_TEXT_KINDS, raw.textType) : undefined;
  if (!kind) return null;
  const { externalId, name, main, text } = mapSevTextTemplate(raw);
  const objectType = known(OBJECT_TYPES, raw.objectType) ?? (raw.objectType ? `unbekannte Belegart (${raw.objectType})` : "");
  return { externalId, name, kind, text, objectType, main, placeholders: sevPlaceholders([text]) };
}
