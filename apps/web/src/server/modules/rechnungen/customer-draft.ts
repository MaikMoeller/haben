import { kontaktSteuerFelder, zahlungsVorgabe } from "@haben/core";
import { eq, sql } from "drizzle-orm";
import { lieferVorgabe, vorgewaehlterAnsprechpartner } from "../../../lib/invoice.ts";
import { kontaktReferenzen } from "../../../lib/referenzen.ts";
import { schema, type Tx } from "../../db/index.ts";
import { kontaktMarkenprofil } from "../stammdaten/index.ts";
import { newDraftDefaults } from "./invoice-drafts.ts";

/*
 * Entwurf mit den Vorgaben eines Kunden, noch ohne Positionen: für Rechnungen, die Haben selbst zusammenstellt, aus
 * Zeiteinträgen (#417) und aus Weiterberechnungen (#1519).
 */

/** Vorgaben des Kunden für den Entwurf und sein vorgewählter Ansprechpartner */
async function customerDefaults(tx: Tx, contactId: string) {
  // Vorgaben des Kunden wie im Rechnungseditor (chooseContact), bei Angebot und API: Format (mit Leitweg-ID XRechnung), Sprache, Zahlungsziel (#2585) und Skonto,
  // die Lieferanschrift aus der Vorgabe (#913), die Umsatzsteuer (#2512), Bestellung und Vertrag (#688)
  const [contact] = await tx
    .select({
      defaultFormat: schema.contacts.defaultFormat,
      leitwegId: schema.contacts.leitwegId,
      language: schema.contacts.language,
      paymentTermDays: schema.contacts.paymentTermDays,
      skonto: schema.contacts.skonto,
      lieferanschriften: schema.contacts.lieferanschriften,
      taxTreatment: schema.contacts.taxTreatment,
      taxExemption: schema.contacts.taxExemption,
      buyerOrderReference: schema.contacts.buyerOrderReference,
      contractReference: schema.contacts.contractReference,
    })
    .from(schema.contacts)
    .where(eq(schema.contacts.id, contactId));
  // Der Standard-Ansprechpartner oder der einzige aktive ist gleich gewählt, nach derselben Regel wie im Editor (#1335, #3880)
  const personen = await tx
    .select({
      id: schema.contactPersons.id,
      contactId: schema.contactPersons.contactId,
      isDefault: schema.contactPersons.isDefault,
      deactivated: sql<boolean>`${schema.contactPersons.deactivatedAt} is not null`,
    })
    .from(schema.contactPersons)
    .where(eq(schema.contactPersons.contactId, contactId));
  return { contact, contactPersonId: vorgewaehlterAnsprechpartner(personen, contactId) || null };
}

/** Entwurf für den Kunden mit Datum `today` ohne Positionen, dazu der Steuersatz der Firma für neue Positionen */
export async function customerDraft(tx: Tx, contactId: string, today: string) {
  const { lines, ...defaults } = await newDraftDefaults(today, await kontaktMarkenprofil(tx, contactId));
  const { contact, contactPersonId } = await customerDefaults(tx, contactId);
  const steuer = kontaktSteuerFelder(contact, defaults.taxTreatment === "kleinunternehmer");
  const draft = {
    ...defaults,
    contactId,
    format: contact?.defaultFormat ?? (contact?.leitwegId ? ("xrechnung-cii" as const) : defaults.format),
    language: contact?.language ?? defaults.language,
    ...zahlungsVorgabe(defaults, contact),
    contactPersonId,
    deliveryAddress: lieferVorgabe(contact?.lieferanschriften),
    ...kontaktReferenzen(contact),
    ...steuer,
    taxTreatment: steuer?.taxTreatment ?? defaults.taxTreatment,
  };
  return { draft, taxRate: lines[0]!.taxRate };
}
