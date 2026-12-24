import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";

/**
 * Ansprechpartner am Kontakt (#424). Eine Person ist änderbar; beim Festschreiben steht ihr Stand als `ansprechpartner` im
 * Käufer des Belegs. Löschbar ist sie nur, solange kein Angebot und keine Rechnung sie nennt, auch kein Entwurf (#3832,
 * Fremdschlüssel der Belege). Sonst wird sie deaktiviert; ein Entwurf behält die gewählte Person trotzdem, neu wählbar
 * sind nur aktive.
 */

export class ContactPersonError extends UserError {}

export const contactPersonInputSchema = z.object({
  name: z.string().trim().min(1, "Name fehlt").max(100),
  email: z
    .string()
    .trim()
    .max(200)
    .refine((v) => v === "" || /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(v), "E-Mail-Adresse ungültig")
    .default(""),
  telefon: z.string().trim().max(50).default(""),
  /** Funktion oder Abteilung; steht nur in Haben, nicht im PDF und nicht in der E-Rechnung */
  funktion: z.string().trim().max(100).default(""),
  /** Freitext für {anrede} in Rechnung und Angebot (#3129), etwa „Sehr geehrte Frau Muster“; nie aus dem Namen abgeleitet, leer = „Guten Tag“ */
  anrede: z.string().trim().max(100).default(""),
});

export type ContactPersonInput = z.input<typeof contactPersonInputSchema>;

export interface ContactPerson {
  id: string;
  contactId: string;
  name: string;
  email: string;
  telefon: string;
  funktion: string;
  anrede: string;
  deactivatedAt: Date | null;
}

const columns = {
  id: schema.contactPersons.id,
  contactId: schema.contactPersons.contactId,
  name: schema.contactPersons.name,
  email: schema.contactPersons.email,
  telefon: schema.contactPersons.telefon,
  funktion: schema.contactPersons.funktion,
  anrede: schema.contactPersons.anrede,
  deactivatedAt: schema.contactPersons.deactivatedAt,
};

/** Alle Personen eines Kontakts, die aktiven zuerst, dann nach Name */
export async function listContactPersons(contactId: string): Promise<ContactPerson[]> {
  return db
    .select(columns)
    .from(schema.contactPersons)
    .where(eq(schema.contactPersons.contactId, contactId))
    .orderBy(sql`${schema.contactPersons.deactivatedAt} is not null`, asc(schema.contactPersons.name), asc(schema.contactPersons.createdAt));
}

/** Alle Personen aller Kontakte samt Telefon, E-Mail und Funktion, für das Adressbuch per CardDAV (#3554) */
export async function listAllContactPersons(): Promise<ContactPerson[]> {
  return db.select(columns).from(schema.contactPersons).orderBy(asc(schema.contactPersons.name), asc(schema.contactPersons.createdAt));
}

export async function createContactPerson(actor: string, contactId: string, input: ContactPersonInput): Promise<string> {
  return withActor(actor, (tx) => insertContactPerson(tx, actor, contactId, input));
}

/** createContactPerson in der Transaktion des Aufrufers */
export async function insertContactPerson(tx: Tx, actor: string, contactId: string, input: ContactPersonInput): Promise<string> {
  const data = contactPersonInputSchema.parse(input);
  const [contact] = await tx.select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
  if (!contact) throw new ContactPersonError("Kontakt nicht gefunden.");
  const [created] = await tx
    .insert(schema.contactPersons)
    .values({ ...data, contactId, createdBy: actor })
    .returning({ id: schema.contactPersons.id });
  return created!.id;
}

export async function updateContactPerson(actor: string, id: string, input: ContactPersonInput): Promise<void> {
  const data = contactPersonInputSchema.parse(input);
  await withActor(actor, async (tx) => {
    const [person] = await tx.select({ id: schema.contactPersons.id }).from(schema.contactPersons).where(eq(schema.contactPersons.id, id)).for("update");
    if (!person) throw new ContactPersonError("Ansprechpartner nicht gefunden.");
    await tx.update(schema.contactPersons).set(data).where(eq(schema.contactPersons.id, id));
  });
}

/** Welche dieser Personen ein Angebot oder eine Rechnung nennt, auch als Entwurf; sie lassen sich nicht löschen */
export async function contactPersonsInUse(ids: string[], executor: Pick<Tx, "selectDistinct"> = db): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { invoices, quotes } = schema;
  const rechnungen = await executor.selectDistinct({ id: invoices.contactPersonId }).from(invoices).where(inArray(invoices.contactPersonId, ids));
  const angebote = await executor.selectDistinct({ id: quotes.contactPersonId }).from(quotes).where(inArray(quotes.contactPersonId, ids));
  return new Set([...rechnungen, ...angebote].flatMap(({ id }) => id ?? []));
}

/**
 * Löscht eine Person, die auf keinem Beleg steht (#3832). `for update` wartet auf einen Entwurf, der sie gerade wählt; die
 * Abfrage danach sieht ihn. Ihr letzter Stand bleibt im Audit-Log.
 */
export async function deleteContactPerson(actor: string, id: string): Promise<void> {
  await withActor(actor, async (tx) => {
    const [person] = await tx.select({ name: schema.contactPersons.name }).from(schema.contactPersons).where(eq(schema.contactPersons.id, id)).for("update");
    if (!person) throw new ContactPersonError("Ansprechpartner nicht gefunden.");
    if ((await contactPersonsInUse([id], tx)).has(id))
      throw new ContactPersonError(`${person.name} steht auf einem Angebot oder einer Rechnung und lässt sich nur deaktivieren.`);
    await tx.delete(schema.contactPersons).where(eq(schema.contactPersons.id, id));
  });
}

/** IDs aller gelöschten Personen aus dem Audit-Log, damit der Abgleich per CardDAV sie als entfernt meldet */
export async function listDeletedContactPersonIds(): Promise<string[]> {
  const rows = await db
    .select({ id: schema.auditLog.rowId })
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.tableName, "contact_persons"), eq(schema.auditLog.action, "DELETE")));
  return rows.flatMap(({ id }) => id ?? []);
}

/** Deaktivieren oder wieder aktivieren */
export async function setContactPersonActive(actor: string, id: string, active: boolean): Promise<void> {
  await withActor(actor, async (tx) => {
    const [person] = await tx.select().from(schema.contactPersons).where(eq(schema.contactPersons.id, id)).for("update");
    if (!person) throw new ContactPersonError("Ansprechpartner nicht gefunden.");
    if (active === (person.deactivatedAt === null)) return;
    await tx
      .update(schema.contactPersons)
      .set({ deactivatedAt: active ? null : sql`now()` })
      .where(eq(schema.contactPersons.id, id));
  });
}

/**
 * Warum eine Person an einem Entwurf des Kontakts nicht gewählt werden darf; null, wenn es geht. Sie muss zum Kontakt
 * gehören und aktiv sein, außer der Entwurf hat sie schon (dann bleibt sie, auch wenn sie inzwischen deaktiviert ist).
 * `for key share` wartet auf ein laufendes Löschen (#3832); bis zum Ende der Transaktion bleibt die Person dann bestehen.
 */
export async function contactPersonProblem(
  executor: Pick<Tx, "select">,
  contactId: string | null,
  personId: string | null,
  current: string | null = null,
): Promise<string | null> {
  if (personId === null) return null;
  if (contactId === null) return "Ansprechpartner brauchen einen Kunden.";
  const [person] = await executor
    .select({ contactId: schema.contactPersons.contactId, deactivatedAt: schema.contactPersons.deactivatedAt })
    .from(schema.contactPersons)
    .where(eq(schema.contactPersons.id, personId))
    .for("key share");
  if (!person) return "Ansprechpartner nicht gefunden.";
  if (person.contactId !== contactId) return "Der Ansprechpartner gehört zu einem anderen Kunden.";
  if (person.deactivatedAt !== null && personId !== current) return "Der Ansprechpartner ist deaktiviert.";
  return null;
}

/** Stand der Person für den Käufer des Belegs (Snapshot beim Festschreiben); leere Angaben fehlen */
export async function ansprechpartnerSnapshot(
  executor: Pick<Tx, "select">,
  personId: string | null,
): Promise<{ name: string; email?: string; telefon?: string; funktion?: string; anrede?: string } | undefined> {
  if (personId === null) return undefined;
  const [person] = await executor.select(columns).from(schema.contactPersons).where(eq(schema.contactPersons.id, personId));
  if (!person) return undefined;
  return {
    name: person.name,
    ...(person.email ? { email: person.email } : {}),
    ...(person.telefon ? { telefon: person.telefon } : {}),
    ...(person.funktion ? { funktion: person.funktion } : {}),
    ...(person.anrede ? { anrede: person.anrede } : {}),
  };
}

/** Alle Personen aller Kontakte für die Auswahl im Editor von Rechnung und Angebot; die Oberfläche filtert nach Kunde und Zustand */
export async function contactPersonOptions(): Promise<{ id: string; contactId: string; name: string; anrede: string; deactivated: boolean }[]> {
  const rows = await db
    .select({
      id: schema.contactPersons.id,
      contactId: schema.contactPersons.contactId,
      name: schema.contactPersons.name,
      anrede: schema.contactPersons.anrede,
      deactivatedAt: schema.contactPersons.deactivatedAt,
    })
    .from(schema.contactPersons)
    .orderBy(asc(schema.contactPersons.name), asc(schema.contactPersons.createdAt));
  return rows.map(({ deactivatedAt, ...person }) => ({ ...person, deactivated: deactivatedAt !== null }));
}
