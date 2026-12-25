import { invoiceDueDate, zahlungsVorgabe } from "@haben/core";
import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { type Company, contactPersonProblem, validMandateOn } from "../stammdaten/index.ts";
import { RecurringError } from "./recurring-error.ts";
import { invoiceForDate, type RechnungsVorlage } from "./recurring-invoice-for-date.ts";

/**
 * Mandat für die Rechnung eines Termins: das jüngste, das am Einzugstag (Fälligkeit) gilt. Ohne gültiges Mandat entsteht
 * keine Rechnung; der Fehler steht an der Vorlage und der Termin wird beim nächsten Lauf nachgeholt. Liegt der Einzugstag
 * eines nachgeholten Termins schon zurück, zählt das am Tag des Laufs gültige Mandat; sonst bliebe die Vorlage mit einem
 * nach diesem Tag unterschriebenen Mandat für immer stehen. Den Einzugstag prüft dann das Festschreiben.
 */
async function mandatAmTermin(contactId: string, dueDate: string, today: string): Promise<string> {
  const mandate = (await validMandateOn(contactId, dueDate)) ?? (dueDate < today ? await validMandateOn(contactId, today) : null);
  if (mandate) return mandate.id;
  const [contact] = await db.select({ name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
  throw new RecurringError(`Kein gültiges Lastschriftmandat für ${contact?.name ?? "den Kunden"} am ${dueDate.split("-").reverse().join(".")}`);
}

/**
 * Die Rechnung einer Vorlage je Termin, wie der Lauf sie anlegt und die Vorschau sie zeigt (#3829): Sprache und Skonto
 * aus dem Kontakt wie beim Anlegen im Editor, das Mandat zur Fälligkeit, dazu Leistungszeitraum und Platzhalter. Ein
 * inzwischen deaktivierter Ansprechpartner fehlt, wie beim Kopieren einer Rechnung; an der Vorlage bleibt er stehen und
 * gilt wieder, sobald er aktiv ist (#3465).
 */
export async function rechnungenZurVorlage(vorlage: RechnungsVorlage, company: Company, today: string) {
  const { contactId, paymentTermDays } = vorlage;
  const [contact] = contactId
    ? await db.select({ language: schema.contacts.language, skonto: schema.contacts.skonto }).from(schema.contacts).where(eq(schema.contacts.id, contactId))
    : [];
  // Bei Lastschrift kein Skonto: eingezogen wird der volle Betrag
  const lastschrift = vorlage.paymentMethod === "lastschrift";
  const skonto = lastschrift ? [] : zahlungsVorgabe(company, contact, paymentTermDays).skonto;
  const personFehlt = (await contactPersonProblem(db, contactId, vorlage.contactPersonId)) !== null;
  const quelle = personFehlt ? { ...vorlage, contactPersonId: null } : vorlage;
  return async (date: string) => {
    const mandat = lastschrift && contactId ? await mandatAmTermin(contactId, invoiceDueDate(date, paymentTermDays, company.bundesland), today) : null;
    return invoiceForDate(quelle, date, contact?.language, skonto, mandat);
  };
}
