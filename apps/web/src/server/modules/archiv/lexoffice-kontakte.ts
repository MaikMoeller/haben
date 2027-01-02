import { type KommunikationArt, telefonProblem } from "@haben/core";
import { type ImportedContact, type LexContactDetails, type LexContactPerson, type LexofficeSource, mapContact, mapLexContactDetails } from "@haben/import";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { MAX_LIEFERANSCHRIFTEN, vorgewaehlterAnsprechpartner } from "../../../lib/invoice.ts";
import { contactPersonInputSchema, deliveryAddressSchema, importLegacyContactNotes, insertContactPerson, takeCustomerNumber } from "../stammdaten/index.ts";
import { storableText } from "./umzug-gemeinsam.ts";
import { addContactWays, contactHistory } from "./umzug-kontaktwege.ts";

/*
 * Kontakte aus Lexware Office beim Abruf (lexoffice.ts): neu anlegen, über den Namen verknüpfen oder ergänzen. Bei einem
 * vorhandenen füllt der Abruf nur leere Felder, was dort nicht hineinpasst, steht in einer Notiz (#4517). Was in Haben
 * geändert, geleert oder gelöscht wurde, bringt ein weiterer Lauf nicht zurück. Was Haben nicht annimmt, nennt der Abruf in der
 * Liste der fehlgeschlagenen Belege; angelegt ist der Kontakt trotzdem.
 */

/** Kontaktwege, die nicht an den Kontakt kommen, stehen in der Notiz, sonst gingen sie mit dem Konto in Lexware Office verloren */
const OVERFLOW_LABELS: Record<KommunikationArt, string> = { email: "Weitere E-Mail-Adresse", telefon: "Weitere Telefonnummer", webseite: "Weitere Webseite" };

const UNREAD = { personen: "Ansprechpartner", bankverbindung: "Bankverbindungen" } as const;

export async function importLexofficeContacts(
  actor: string,
  client: LexofficeSource,
  progress: LexofficeImportProgress,
  signal: AbortSignal,
  save: () => Promise<void>,
) {
  const isKnownPerson = await knownPersons();
  const notes: ContactNote[] = [];
  const unread: Record<keyof typeof UNREAD, string[]> = { personen: [], bankverbindung: [] };
  for await (const source of client.contacts()) {
    // Die Sicherung aus der Web-Oberfläche liest ohne Netz und kennt das Signal nicht: selbst prüfen
    signal.throwIfAborted();
    const raw = storableText(source);
    const contact = mapContact(raw);
    const details = mapLexContactDetails(raw);
    const { id, problems, hint, missing, overflow, otherCustomerNumber, otherNumbers, morePersons } = await withActor(actor, async (tx) => {
      const contactId = await findOrCreate(tx, contact, progress);
      return { id: contactId, ...(await supplement(tx, actor, contactId, contact, details, isKnownPerson)) };
    });
    // Lexware Office nennt keine Zeit der Notiz
    const text = [details.note, ...overflow.map((way) => `${OVERFLOW_LABELS[way.art]}: ${way.wert}`)].filter(Boolean).join("\n");
    if (text) notes.push({ contactId: id, externalId: contact.lexofficeId, text, createdAt: new Date() });
    // Eigene Notiz, weil auch die Sicherung die Kundennummer nennt: In der Notiz darunter kürzte sie die übrigen Zeilen weg
    if (otherCustomerNumber) notes.push({ contactId: id, externalId: `${contact.lexofficeId}/kundennummer`, text: otherCustomerNumber, createdAt: new Date() });
    // Eigene Notiz für das, was nur die Public API nennt: Ein späterer Lauf mit der Sicherung kürzte sie sonst
    const apiOnly = [details.kaeuferreferenz && `Käuferreferenz: ${details.kaeuferreferenz}`, ...otherNumbers, ...morePersons.map(personLine)];
    const apiText = apiOnly.filter(Boolean).join("\n");
    if (apiText) notes.push({ contactId: id, externalId: `${contact.lexofficeId}/public-api`, text: apiText, createdAt: new Date() });
    for (const kind of raw.unreadInBackup ?? []) if (missing[kind]) unread[kind].push(contact.name);
    const failed = (suffix: string, message: string) =>
      progress.failed.push({
        lexofficeId: `lexoffice/contact/${contact.lexofficeId}${suffix}`,
        number: contact.kundennummer ?? contact.lieferantennummer ?? contact.name,
        message,
      });
    if (problems.length > 0) failed("", `Kontakt übernommen, ohne: ${problems.join("; ")}`);
    if (hint) failed("/mail", hint);
    await save();
  }
  if (notes.length > 0) await withActor(actor, (tx) => writeNotes(tx, actor, notes));
  for (const kind of ["personen", "bankverbindung"] as const)
    if (unread[kind].length > 0)
      progress.failed.push({
        lexofficeId: `lexoffice/contacts/${kind}`,
        number: "Kontakte",
        message: `${UNREAD[kind]} stehen in der Sicherung, Haben liest sie dort noch nicht. Trag sie von Hand nach bei: ${unread[kind].join(", ")}`,
      });
}

const personLine = ({ name, email, telefon }: LexContactPerson) => `Weiterer Ansprechpartner: ${[name, email, telefon].filter(Boolean).join(", ")}`;

type ContactNote = Parameters<typeof importLegacyContactNotes>[3][number];

/** Ohne die Notizen von Kontakten, die jemand während des Abrufs gelöscht hat; die übrigen sind bis zum Schreiben vor dem Löschen gesperrt */
async function writeNotes(tx: Tx, actor: string, notes: readonly ContactNote[]): Promise<void> {
  const c = schema.contacts;
  const rows = await tx.select({ id: c.id }).from(c).where(isNotNull(c.lexofficeId)).orderBy(asc(c.id)).for("key share");
  const existing = new Set(rows.map((row) => row.id));
  await importLegacyContactNotes(
    tx,
    actor,
    "lexoffice",
    notes.filter((note) => existing.has(note.contactId)),
  );
}

/**
 * Sperrt wie beim Anlegen die Vergabe der Kundennummern, damit Haben die Nummer aus Lexware Office nicht gleichzeitig an einen
 * neuen Kunden gibt. Reihenfolge der Sperren (docs/architektur-ablauf.md): Kontaktzeile, Firmenzeile, erstes Schreiben.
 */
async function sperreNummernvergabe(tx: Tx, { kundennummer }: ImportedContact): Promise<void> {
  if (kundennummer) await takeCustomerNumber(tx, kundennummer);
}

/**
 * Kontakt aus einem früheren Lauf, sonst ein gleichnamiger ohne ID aus Lexware Office, sonst ein neuer. Ein vorhandener ist bis
 * zum Ende der Transaktion gesperrt, damit der Abruf keine gleichzeitige Änderung überschreibt; wird er gerade gelöscht,
 * wartet die Abfrage und findet ihn nicht mehr. `no key update` wie lockContacts.
 */
async function findOrCreate(tx: Tx, contact: ImportedContact, progress: LexofficeImportProgress): Promise<string> {
  const c = schema.contacts;
  const [known] = await tx.select({ id: c.id }).from(c).where(eq(c.lexofficeId, contact.lexofficeId)).for("no key update");
  if (known) {
    await sperreNummernvergabe(tx, contact);
    return known.id;
  }
  const [sameName] = await tx
    .select({ id: c.id })
    .from(c)
    .where(and(isNull(c.lexofficeId), sql`lower(${c.name}) = lower(${contact.name})`))
    .limit(1)
    .for("no key update");
  await sperreNummernvergabe(tx, contact);
  if (sameName) {
    // Rollen nur ergänzen: Lieferant in Lexoffice wird auch hier Lieferant, die Kundenrolle bleibt
    await tx
      .update(c)
      .set({
        lexofficeId: contact.lexofficeId,
        ...(contact.isVendor ? { isSupplier: true, lieferantennummer: sql`coalesce(${c.lieferantennummer}, ${contact.lieferantennummer})` } : {}),
      })
      .where(eq(c.id, sameName.id));
    progress.contactsLinked += 1;
    return sameName.id;
  }
  const { lexofficeId, kundennummer, lieferantennummer, name, adresszusatz, strasse, plz, ort, land, ustId } = contact;
  const [created] = await tx
    .insert(c)
    .values({
      ...{ lexofficeId, kundennummer, lieferantennummer, name, adresszusatz, strasse, plz, ort, land, ustId },
      // Ohne Rolle in Lexoffice gilt der Kontakt wie bisher als Kunde
      isCustomer: contact.isCustomer || !contact.isVendor,
      isSupplier: contact.isVendor,
      // Lieferadressen aus Lexware Office als gespeicherte Lieferanschriften, ohne Vorgabe (#913). Lexware Office gibt keine
      // Form der PLZ und keine Längen vor; nur gültige und höchstens so viele, wie die Liste fasst, sonst scheitert jedes
      // spätere Speichern der Liste und die Übernahme in eine andere Instanz
      lieferanschriften: contact.lieferanschriften.filter((a) => deliveryAddressSchema.safeParse(a).success).slice(0, MAX_LIEFERANSCHRIFTEN),
      archivedAt: contact.archived ? new Date() : null,
    })
    .returning({ id: c.id });
  progress.contacts += 1;
  return created!.id;
}

type IsKnownPerson = (contactId: string, person: LexContactPerson, field: PersonField) => boolean;

async function supplement(
  tx: Tx,
  actor: string,
  contactId: string,
  { kundennummer }: ImportedContact,
  details: LexContactDetails,
  isKnownPerson: IsKnownPerson,
) {
  const { contacts: c, contactPersons: p } = schema;
  const history = await contactHistory(tx, contactId);
  const before = await offerPersonEmail(tx, contactId);
  const persons = await addPersons(tx, actor, contactId, details.persons, isKnownPerson);
  const offerRecipient = { before, after: await offerPersonEmail(tx, contactId) };
  const { problems, hint, overflow } = await addContactWays(tx, contactId, details.ways, history, { offerRecipient, onlyEmpty: true });
  const numbers = await fillEmpty(tx, contactId, details, history);
  const customer = await fillCustomerNumber(tx, contactId, kundennummer, history);
  const [contact] = await tx.select({ iban: c.iban }).from(c).where(eq(c.id, contactId));
  const [person] = await tx.select({ id: p.id }).from(p).where(eq(p.contactId, contactId)).limit(1);
  return {
    problems: [...customer.problems, ...numbers.problems, ...problems, ...persons.problems],
    hint,
    overflow,
    otherCustomerNumber: customer.other,
    otherNumbers: numbers.other,
    morePersons: persons.more,
    missing: { personen: !person, bankverbindung: !contact!.iban },
  };
}

/** An wen ein neues Angebot geht: E-Mail-Adresse des vorausgewählten Ansprechpartners (rechnungen/mail-empfaenger.ts) */
async function offerPersonEmail(tx: Tx, contactId: string): Promise<string> {
  const p = schema.contactPersons;
  const persons = await tx
    .select({ id: p.id, contactId: p.contactId, isDefault: p.isDefault, deactivated: sql<boolean>`${p.deactivatedAt} is not null`, email: p.email })
    .from(p)
    .where(eq(p.contactId, contactId));
  const chosen = vorgewaehlterAnsprechpartner(persons, contactId);
  return persons.find((person) => person.id === chosen)?.email ?? "";
}

/**
 * Kundennummer nur in ein Feld, das nie gefüllt war, und nur, wenn sie kein anderer Kontakt trägt (#3437). `other` nennt sie,
 * wenn sie am Kontakt nie stand und auch jetzt nicht dorthin kommt.
 */
async function fillCustomerNumber(tx: Tx, contactId: string, number: string | null, history: readonly Record<string, unknown>[]) {
  const result = { problems: [] as string[], other: "" };
  if (!number || history.some((version) => version.kundennummer === number)) return result;
  const c = schema.contacts;
  const note = `Kundennummer in Lexware Office: ${number}`;
  if (history.some((version) => version.kundennummer)) return { ...result, other: note };
  const [owner] = await tx.select({ name: c.name }).from(c).where(eq(c.kundennummer, number)).limit(1);
  if (owner) return { problems: [`Kundennummer „${number}“: hat schon „${owner.name}“`], other: note };
  await tx.update(c).set({ kundennummer: number }).where(eq(c.id, contactId));
  return result;
}

/** Wie im Kontaktformular (contactSchema) */
const MAX_VENDOR_NUMBER = 40;

/**
 * Leitweg-ID und unsere Lieferantennummer nur in ein Feld, das nie gefüllt war: Was jemand in Haben geleert hat, bleibt leer.
 * `other` nennt Werte, die am Kontakt nie standen, weil dort schon ein anderer steht.
 */
async function fillEmpty(tx: Tx, contactId: string, details: LexContactDetails, history: readonly Record<string, unknown>[]) {
  const neverFilled = (column: string) => history.every((version) => !version[column]);
  const isOther = (column: string, value: string) => value !== "" && !neverFilled(column) && history.every((version) => version[column] !== value);
  const { leitwegId, unsereLieferantennummer } = details;
  const fillVendorNumber = unsereLieferantennummer !== "" && neverFilled("unsere_lieferantennummer");
  const tooLong = unsereLieferantennummer.length > MAX_VENDOR_NUMBER;
  const values = {
    ...(leitwegId && neverFilled("leitweg_id") ? { leitwegId } : {}),
    ...(fillVendorNumber && !tooLong ? { unsereLieferantennummer } : {}),
  };
  if (Object.keys(values).length > 0) await tx.update(schema.contacts).set(values).where(eq(schema.contacts.id, contactId));
  return {
    problems: fillVendorNumber && tooLong ? [`Unsere Lieferantennummer „${unsereLieferantennummer}“: höchstens ${MAX_VENDOR_NUMBER} Zeichen`] : [],
    other: [
      isOther("leitweg_id", leitwegId) && `Leitweg-ID in Lexware Office: ${leitwegId}`,
      isOther("unsere_lieferantennummer", unsereLieferantennummer) && `Unsere Lieferantennummer in Lexware Office: ${unsereLieferantennummer}`,
    ].filter((line) => line !== false),
  };
}

type PersonField = "name" | "email" | "telefon";
const personKey = (contactId: string, name: string, field: PersonField, value: string) => [contactId, name, field, value].join("\n").toLowerCase();

/**
 * Ob am Kontakt je eine Person dieses Namens stand (`name`) oder an ihr je diese E-Mail oder dieses Telefon, auch an einer in
 * Haben umbenannten oder gelöschten; das weiß das Audit-Log
 */
async function knownPersons(): Promise<IsKnownPerson> {
  const a = schema.auditLog;
  const column = (name: string) => sql<string>`coalesce(${a.newValue} ->> ${name}, '')`;
  const rows = await db
    .select({ contactId: column("contact_id"), name: column("name"), email: column("email"), telefon: column("telefon") })
    .from(a)
    .where(and(eq(a.tableName, "contact_persons"), isNotNull(a.newValue)));
  const fields = ["name", "email", "telefon"] as const;
  const known = new Set(rows.flatMap((row) => fields.map((field) => personKey(row.contactId, row.name, field, row[field]))));
  return (contactId, person, field) => person[field] === "" || known.has(personKey(contactId, person.name, field, person[field]));
}

/**
 * Ansprechpartner für einen Kontakt, der in Haben noch keine Personen hat; sonst kommen sie als `more` zurück und bleiben
 * unangelegt. Der Hauptansprechpartner steht in Lexware Office auf den Belegen und wird deshalb der Standard (#3880).
 * `problems` ist, was an einer neuen Person fehlt; die ganze Angabe steht dann auch in `more`.
 */
async function addPersons(
  tx: Tx,
  actor: string,
  contactId: string,
  persons: readonly LexContactPerson[],
  isKnownPerson: IsKnownPerson,
): Promise<{ problems: string[]; more: LexContactPerson[] }> {
  const p = schema.contactPersons;
  // Gleichnamige sind verschiedene Personen, wenn sich E-Mail oder Telefon unterscheiden; bei gleichen gewinnt der Hauptansprechpartner
  const existing = new Set((await tx.select({ name: p.name }).from(p).where(eq(p.contactId, contactId))).map((row) => row.name.toLowerCase()));
  // An einer Person, die noch da ist, zählt auch eine E-Mail oder Nummer, die in Haben nie stand
  const isNew = (person: LexContactPerson) =>
    !isKnownPerson(contactId, person, "name") ||
    (existing.has(person.name.toLowerCase()) && !(isKnownPerson(contactId, person, "email") && isKnownPerson(contactId, person, "telefon")));
  const candidates = persons.filter(isNew).sort((a, b) => Number(a.primary) - Number(b.primary));
  const fresh = [...new Map(candidates.map((person) => [[person.name, person.email, person.telefon].join("\n").toLowerCase(), person])).values()];
  if (existing.size > 0) return { problems: [], more: fresh.sort((a, b) => Number(b.primary) - Number(a.primary)) };
  const defaultPerson = fresh.find((person) => person.primary);
  const problems: string[] = [];
  const more: LexContactPerson[] = [];
  for (const person of fresh) {
    const { name, email, telefon } = person;
    const emailOk = contactPersonInputSchema.shape.email.safeParse(email).success;
    const telefonOk = telefon === "" || (telefonProblem(telefon) === null && contactPersonInputSchema.shape.telefon.safeParse(telefon).success);
    if (!emailOk) problems.push(`E-Mail-Adresse „${email}“ von ${name}`);
    if (!telefonOk) problems.push(`Telefonnummer „${telefon}“ von ${name}`);
    const input = { name, email: emailOk ? email : "", telefon: telefonOk ? telefon : "", isDefault: person === defaultPerson };
    const nameOk = contactPersonInputSchema.safeParse(input).success;
    if (!nameOk || !emailOk || !telefonOk) more.push(person);
    if (nameOk) await insertContactPerson(tx, actor, contactId, input);
    else problems.push(`Ansprechpartner „${name}“: Name zu lang`);
  }
  return { problems, more };
}
