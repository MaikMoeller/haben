import { skontoProblem } from "@haben/core";
import {
  firstByContact,
  isSevMainContact,
  mapSevContact,
  mapSevContactDetails,
  mapSevContactWays,
  type SevCommunicationWay,
  type SevContactAddress,
  type SevContactDetails,
  type SevdeskClient,
} from "@haben/import";
import { and, eq, isNull, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema, type Tx } from "../../db/index.ts";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { bankfelder } from "../stammdaten/index.ts";
import { loadSevdeskContactWays } from "./sevdesk-kontaktwege.ts";
import { addContactWays, contactHistory } from "./umzug-kontaktwege.ts";
import type { Save } from "./umzug-lauf.ts";

/*
 * Kontakte aus sevDesk beim Abruf (sevdesk.ts): neu anlegen, über den Namen verknüpfen oder Rollen ergänzen. Leitweg-ID,
 * Zahlungsziel, Skonto und IBAN füllen nur ein leeres Feld (#3629, #2585, #3773), Kontaktwege kommen dazu (#916,
 * umzug-kontaktwege.ts). Was Haben nicht übernimmt, nennt der Abruf in der Liste der fehlgeschlagenen Belege, solange das
 * Feld in Haben leer ist; angelegt ist der Kontakt trotzdem.
 */

/** 1. Kontakte mit erster Adresse und allen Kontaktwegen; eindeutige Rollen auch im Bestand ergänzen */
export async function importSevdeskContacts(actor: string, client: SevdeskClient, progress: LexofficeImportProgress, save: Save) {
  const addresses: SevContactAddress[] = [];
  for await (const a of client.contactAddresses()) addresses.push(a);
  const waysBy = await loadSevdeskContactWays(client, progress);
  const addressBy = firstByContact(addresses);
  for await (const raw of client.contacts()) {
    if (!isSevMainContact(raw)) continue;
    const contact = mapSevContact(raw, addressBy.get(String(raw.id)));
    const ways = waysBy.get(String(raw.id)) ?? [];
    const details = mapSevContactDetails(raw);
    const confirmedRole = contact.role === "supplier" ? { isSupplier: true } : contact.role === "customer" ? { isCustomer: true } : {};
    const { problems, hint } = await withActor(actor, async (tx) => {
      const [known] = await tx.select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.sevdeskId, contact.sevdeskId));
      if (known) {
        // Ohne Herkunft je Rollenfeld lässt sich eine zweite Rolle nicht sicher als Importfehler erkennen.
        if (contact.role) {
          const roleColumn = contact.role === "supplier" ? schema.contacts.isSupplier : schema.contacts.isCustomer;
          await tx
            .update(schema.contacts)
            .set(confirmedRole)
            .where(and(eq(schema.contacts.id, known.id), eq(roleColumn, false)));
        }
        return supplement(tx, known.id, details, ways);
      }
      const [sameName] = await tx
        .select({ id: schema.contacts.id })
        .from(schema.contacts)
        .where(and(isNull(schema.contacts.sevdeskId), sql`lower(${schema.contacts.name}) = lower(${contact.name})`))
        .limit(1);
      if (sameName) {
        await tx
          .update(schema.contacts)
          .set({ sevdeskId: contact.sevdeskId, ...confirmedRole })
          .where(eq(schema.contacts.id, sameName.id));
        progress.contactsLinked += 1;
        return supplement(tx, sameName.id, details, ways);
      }
      const [created] = await tx
        .insert(schema.contacts)
        .values({
          sevdeskId: contact.sevdeskId,
          // Haben braucht eine Rolle; unklare Kategorien erhalten nur bei Neuanlage die bisherige Kunden-Ausgangsrolle.
          isCustomer: contact.role !== "supplier",
          isSupplier: contact.role === "supplier",
          kundennummer: contact.kundennummer,
          name: contact.name,
          strasse: contact.strasse,
          plz: contact.plz,
          ort: contact.ort,
          land: contact.land,
          ustId: contact.ustId,
        })
        .returning({ id: schema.contacts.id });
      progress.contacts += 1;
      return supplement(tx, created!.id, details, ways);
    });
    if (problems.length > 0)
      progress.failed.push({
        lexofficeId: `sevdesk/contact/${contact.sevdeskId}`,
        number: contact.kundennummer ?? contact.name,
        message: `Kontakt übernommen, ohne: ${problems.join("; ")}`,
      });
    if (hint) progress.failed.push({ lexofficeId: `sevdesk/contact/${contact.sevdeskId}/mail`, number: contact.kundennummer ?? contact.name, message: hint });
    await save();
  }
}

async function supplement(tx: Tx, contactId: string, details: SevContactDetails, ways: readonly SevCommunicationWay[]) {
  // Gesperrt bis zum Ende der Transaktion: Eine Änderung in Haben, die gleichzeitig läuft, überschreibt der Abruf nicht
  await tx.select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.id, contactId)).for("update");
  const history = await contactHistory(tx, contactId);
  const { problems, hint } = await addContactWays(tx, contactId, mapSevContactWays(ways), history);
  return { problems: [...(await fillEmpty(tx, contactId, details, history)), ...problems], hint };
}

/**
 * Leitweg-ID, Zahlungsziel, Skonto und IBAN nur in ein leeres Feld, das nie gefüllt war: Was jemand in Haben geleert hat,
 * bleibt leer. Bei Zahlungsziel und Skonto ist null leer („wie in den Einstellungen“); 0 Tage heißt sofort fällig, eine leere
 * Liste „kein Skonto“, beides bleibt. Gibt zurück, was danach noch fehlt und warum, solange das Feld leer ist, und
 * „umsatzsteuerbefreit“, solange der Kontakt keine eigene Umsatzsteuer-Vorgabe hat.
 */
async function fillEmpty(tx: Tx, contactId: string, details: SevContactDetails, history: readonly Record<string, unknown>[]): Promise<string[]> {
  const c = schema.contacts;
  const [contact] = await tx
    .select({
      leitwegId: c.leitwegId,
      skonto: c.skonto,
      iban: c.iban,
      bankverbindungen: c.bankverbindungen,
      taxTreatment: c.taxTreatment,
      isCustomer: c.isCustomer,
      paymentTermDays: c.paymentTermDays,
    })
    .from(c)
    .where(eq(c.id, contactId));
  const neverFilled = (column: string) => history.every((version) => version[column] == null || version[column] === "");
  const terms = paymentTerms(contact!, details, neverFilled);
  // Zahlungsziel und Skonto am Kontakt gelten in Haben für Rechnungen an ihn, nicht für seine Rechnungen an dich: beim
  // Lieferanten nur im Archiv, ohne Punkt beim Abruf, wie die übrigen Angaben ohne Feld in Haben
  const { zahlungsziel: _term, skonto: _discount, ...otherProblems } = details.problems;
  const problems: SevContactDetails["problems"] = contact!.isCustomer ? { ...details.problems, ...terms.problems } : otherProblems;
  const values = {
    ...(details.leitwegId && neverFilled("leitweg_id") ? { leitwegId: details.leitwegId } : {}),
    ...(details.iban && neverFilled("iban") ? bankfelder({ iban: details.iban }, contact) : {}),
    ...(contact!.isCustomer ? terms.values : {}),
  };
  if (Object.keys(values).length > 0) await tx.update(c).set(values).where(eq(c.id, contactId));
  const after = { ...contact!, ...values };
  const open = {
    leitwegId: !after.leitwegId,
    zahlungsziel: after.paymentTermDays == null,
    skonto: after.skonto == null,
    iban: !after.iban,
    steuerfrei: after.taxTreatment == null,
  };
  return (Object.keys(problems) as (keyof typeof problems)[]).filter((field) => open[field]).map((field) => problems[field]!);
}

/**
 * Zahlungsziel und Skonto eines Kunden. Beide werden aneinander gemessen wie beim Speichern des Kontakts (assertSkontoImZiel),
 * sonst ließe er sich danach nicht ändern: das Ziel am Skonto, das schon dasteht, das neue Skonto am Ziel danach.
 */
function paymentTerms(
  contact: Pick<typeof schema.contacts.$inferSelect, "paymentTermDays" | "skonto">,
  details: SevContactDetails,
  neverFilled: (column: string) => boolean,
) {
  const onlyArchived = (field: string, reason: string) => `${field} nur im Archiv: ${reason.replace(/\.$/, "")}`;
  const newTerm = neverFilled("payment_term_days") ? details.zahlungsziel : null;
  const termProblem = newTerm !== null && contact.skonto ? skontoProblem(contact.skonto, newTerm) : null;
  const term = termProblem ? contact.paymentTermDays : (newTerm ?? contact.paymentTermDays);
  const newDiscount = neverFilled("skonto") ? details.skonto : null;
  const discountProblem = newDiscount && term !== null ? skontoProblem([newDiscount], term) : null;
  return {
    values: {
      ...(newTerm !== null && !termProblem ? { paymentTermDays: newTerm } : {}),
      ...(newDiscount && !discountProblem ? { skonto: [newDiscount] } : {}),
    },
    problems: {
      ...(termProblem ? { zahlungsziel: onlyArchived("Zahlungsziel", termProblem) } : {}),
      ...(discountProblem ? { skonto: onlyArchived("Skonto", discountProblem) } : {}),
    },
  };
}
