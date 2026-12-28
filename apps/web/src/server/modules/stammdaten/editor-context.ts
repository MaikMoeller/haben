import { arbeitskostenFelder, circleKey, legalInfo } from "@haben/core";
import { legalLine } from "@haben/dokumente";
import { db, schema } from "../../db/index.ts";
import { today } from "../../today.ts";
import { type Article, listCatalogArticles } from "./articles.ts";
import { listBankverbindungen } from "./bankverbindungen.ts";
import { backgroundInfo } from "./background.ts";
import { letterIssues, loadCompany, sellerIssues } from "./company.ts";
import { contactPersonOptions } from "./contact-persons.ts";
import { listContacts } from "./contacts.ts";
import { contactsLastUsed } from "./contact-choices.ts";
import { kleinunternehmerStand } from "./kleinunternehmer-verlauf.ts";
import { loadDesign } from "./letterhead.ts";
import { logoInfo } from "./logo.ts";
import { markenprofileFuerEditor } from "./markenprofile.ts";
import { mandateOptions } from "./sepa-mandate.ts";
import { listTextBlocks } from "./text-blocks.ts";
import { listUnits, type Unit } from "./units.ts";

/** Artikel für die Auswahl in den Positionen: in Editoren von Rechnung und Angebot und im freien Lieferschein (#390) */
export const articleOptions = (articles: Article[]) =>
  articles.map(
    ({ id, number, description, detail, descriptionEn, detailEn, unit, unitPrice, taxRate, priceIncludesTax, requiredFields, imageSha256, ...kosten }) => ({
      id,
      number,
      description,
      detail,
      descriptionEn,
      detailEn,
      unit,
      unitPrice,
      taxRate,
      priceIncludesTax,
      ...arbeitskostenFelder(kosten),
      requiredFields,
      imageSha256,
    }),
  );

/** Eigene Einheiten (#748) für die Auswahl in den Positionen, ohne archivierte */
export const activeUnitLabels = (units: Unit[]) => units.filter((unit) => !unit.archivedAt).map((unit) => unit.label);

/** Ein Kontakt, wie `role` ihn sehen darf: „vertrieb“ (#607) ohne Bankverbindungen und Nummern aus der Buchhaltung */
export const kontaktFuerRolle = <T extends { iban: unknown; bankverbindungen: unknown; debitorNr: unknown; kreditorNr: unknown }>(
  contact: T,
  role: string,
): T => (role === "vertrieb" ? { ...contact, iban: null, bankverbindungen: [], debitorNr: null, kreditorNr: null } : contact);

/** Textbausteine zum Einfügen, mit „Standard für“ und Markenprofil (#245): Beim Wechsel des Profils wechseln unveränderte Texte mit */
const textBlockOptions = (blocks: Awaited<ReturnType<typeof listTextBlocks>>) =>
  blocks.map(({ id, name, kind, text, contactId, standardFuer, letterheadProfileId }) => ({
    id,
    name,
    kind,
    text,
    contactId,
    standardFuer,
    letterheadProfileId,
  }));

/** Gestaltung eines Markenprofils für Vorschau und Gestaltung im Editor, Logo und Briefpapier als Prüfsumme; ohne Angabe das Standardprofil */
export async function gestaltungFuerEditor(profil?: string | null) {
  const [design, logo, background] = await Promise.all([loadDesign(db, profil), logoInfo(profil), backgroundInfo(profil)]);
  return { design, logo: logo?.sha256 ?? null, background: background?.sha256 ?? null };
}

/** Gemeinsame Daten für den Rechnungs- und den Angebotseditor, mit der letzten vergebenen Nummer je Jahr */
/** `role` „vertrieb“ (#607): nur Kunden, ohne ihre Bankdaten und Nummern aus der Buchhaltung */
export async function editorContext(kind: "rechnung" | "angebot", status: "draft" | "final", role = "inhaber") {
  const [company, counters, contacts, lastUsed, articles, textBlocks, gestaltung, mandates, contactPersons, units, bankverbindungen, kuStand, markenprofile] =
    await Promise.all([
      loadCompany(),
      kind === "rechnung" ? db.select().from(schema.invoiceNumberCounters) : db.select().from(schema.quoteNumberCounters),
      listContacts(),
      contactsLastUsed("kunde"),
      // Die Leseansicht zeigt die festgeschriebenen Positionen und braucht keine aktuellen Kundenrabatte.
      status === "draft" ? editorArticles() : [],
      listTextBlocks(),
      gestaltungFuerEditor(),
      kind === "rechnung" ? mandateOptions(today()) : Promise.resolve([]),
      contactPersonOptions(),
      listUnits(),
      listBankverbindungen(),
      kind === "rechnung" ? kleinunternehmerStand() : Promise.resolve(undefined),
      markenprofileFuerEditor(),
    ]);
  const { name, strasse, plz, ort, email, telefon, steuernummer, ustId, iban, bic, bank, kontoinhaber } = company;
  const vertrieb = role === "vertrieb";
  return {
    /** Mit dem Zeitpunkt der letzten Rechnung oder des letzten Angebots für „Zuletzt verwendet“ in der Kundenauswahl */
    contacts: (vertrieb ? contacts.filter((contact) => contact.isCustomer) : contacts).map((contact) => ({
      ...kontaktFuerRolle(contact, role),
      lastUsed: lastUsed.get(contact.id) ?? null,
    })),
    /** Gültige Lastschriftmandate je Kunde (#445), für die Zahlungsart der Rechnung */
    mandates: vertrieb ? mandates.map((mandat) => ({ ...mandat, debtorIban: "" })) : mandates,
    /** Ansprechpartner aller Kunden (#424), für die Auswahl unter „Kunde“ */
    contactPersons: vertrieb ? contactPersons.filter((person) => contacts.some((c) => c.id === person.contactId && c.isCustomer)) : contactPersons,
    /** Weitere Zahlungskonten (#1887) und die IBAN des Standards */
    bankverbindungen: bankverbindungen.map(({ id, bezeichnung, iban: kontoIban }) => ({ id, bezeichnung, iban: kontoIban })),
    standardIban: iban,
    /** Markenprofile (#245); die Auswahl im Editor erst ab dem zweiten */
    markenprofile,
    articles,
    textBlocks: textBlockOptions(textBlocks),
    /** Eigene Einheiten (#748) für die Auswahl in den Positionen, ohne archivierte */
    units: activeUnitLabels(units),
    company: {
      name,
      strasse,
      plz,
      ort,
      email,
      telefon,
      steuernummer,
      ustId,
      iban,
      bic,
      bank,
      kontoinhaber,
      ...gestaltung,
      accent: gestaltung.design.accent,
      legal: legalLine(legalInfo(company)),
    },
    sellerIssues: sellerIssues(company, true, kind !== "angebot"),
    letterIssues: letterIssues(company),
    bundesland: company.bundesland,
    kleinunternehmer: company.kleinunternehmer,
    /** Verlauf für § 19 nach dem Wechsel zur Regelbesteuerung (#2014): Der Editor prüft den Leistungstag wie der Server */
    kleinunternehmerStand: kuStand,
    tageskurs: company.tageskurs,
    /** Skonto-Vorgabe für Kunden ohne eigenes */
    companySkonto: company.skonto,
    /** Zahlungsziel für Kunden ohne eigenes (#2585) */
    companyPaymentTermDays: company.paymentTermDays,
    /** Vorlagen für den Zahlungsplan im Angebot */
    planTemplates: company.paymentPlanTemplates,
    numberFormat: kind === "rechnung" ? company.invoiceNumberFormat : company.quoteNumberFormat,
    /** Letzte Nummer je Kreis: Jahr, YYYYMM monatlich oder 0 durchlaufend; beim Kundenkreis Kreis:Kontakt (#1426) */
    numberCounters: Object.fromEntries(counters.map((c) => [circleKey(c.year, c.contactId), c.last])) as Record<string, number>,
    numberRunning: kind === "rechnung" ? company.invoiceCounterRunning : company.quoteCounterRunning,
    numberMonthly: kind === "rechnung" ? company.invoiceCounterMonthly : company.quoteCounterMonthly,
    /** Zähler kreist je Kunde (#1426): der Editor zeigt den Kreis des gewählten Kontakts */
    numberPerCustomer: kind === "rechnung" ? company.invoiceCounterPerCustomer : company.quoteCounterPerCustomer,
  };
}

/** Katalog für Rechnung, Angebot und direkte Auftragsbestätigung, ohne interne Notizen. */
export async function editorArticles() {
  const articles = await listCatalogArticles();
  return articleOptions(articles).map((option, i) => ({ ...option, discounts: articles[i]!.discounts.filter((d) => !d.inactiveName) }));
}
