import type { z } from "zod";
import { gespeicherteKontaktVorgabe, kontaktBankverbindungen, kontaktwege } from "@haben/core";
import {
  contactSchema as contactInputSchema,
  createContact,
  createContactForReference,
  findContactByReference,
  getContact,
  listContacts,
  updateContact,
  type Contact,
  type ContactReference,
} from "../stammdaten/index.ts";
import { tagsOfContacts } from "../tags/index.ts";
import { repeatWhenDraftChanged } from "./draft-changed.ts";
import { fail, notFound, ok, validate, type ApiRequest, type ApiResult } from "./http.ts";
import { CONTACT_DEFAULTS, contactCreateSchema, contactPatchSchema, contactQuerySchema, type contactSchema } from "./contacts-schemas.ts";

/*
 * Kontakte über die REST-API: auflisten, lesen, anlegen, ändern. Löschen geht nur in Haben (#3830), Kontakte sind versioniert.
 * Mit externalSource und externalId findet ein Dienst seine Kontakte wieder (#3500), Anlegen damit ist idempotent.
 */

type ContactOut = z.output<typeof contactSchema>;

export function contactOut(contact: Contact, baseUrl: string, tags: readonly { name: string }[]): ContactOut {
  return {
    id: contact.id,
    kundennummer: contact.kundennummer,
    name: contact.name,
    adresszusatz: contact.adresszusatz,
    strasse: contact.strasse,
    plz: contact.plz,
    ort: contact.ort,
    land: contact.land,
    email: contact.email,
    telefon: contact.telefon,
    kommunikation: kontaktwege(contact),
    ustId: contact.ustId,
    iban: contact.iban,
    bankverbindungen: kontaktBankverbindungen(contact).map((b) => ({ ...b })),
    leitwegId: contact.leitwegId,
    unsereLieferantennummer: contact.unsereLieferantennummer,
    anrede: contact.anrede,
    buyerOrderReference: contact.buyerOrderReference,
    contractReference: contact.contractReference,
    hourlyRateCents: contact.hourlyRateCents,
    isCustomer: contact.isCustomer,
    isSupplier: contact.isSupplier,
    isSammelkontakt: contact.isSammelkontakt,
    kundenart: contact.kundenart,
    defaultFormat: contact.defaultFormat,
    language: contact.language,
    paymentTermDays: contact.paymentTermDays,
    taxTreatment: gespeicherteKontaktVorgabe(contact.taxTreatment),
    taxExemption: contact.taxExemption,
    eInvoiceExemption: contact.eInvoiceExemption,
    paymentReminders: contact.paymentReminders,
    lieferanschriften: contact.lieferanschriften.map((address) => ({ adresszusatz: "", ...address })),
    tags: tags.map((tag) => tag.name),
    externalSource: contact.externalSource,
    externalId: contact.externalId,
    version: contact.version,
    archived: contact.archivedAt !== null,
    url: `${baseUrl}/kontakte/${contact.id}`,
    createdAt: contact.createdAt.toISOString(),
    updatedAt: contact.updatedAt.toISOString(),
  };
}

/**
 * Eingabe der Oberfläche aus einem gespeicherten Kontakt, für Änderungen einzelner Felder. Mit allen Feldern des
 * Schemas: Was hier fehlt, setzte contactSchema auf seine Vorgabe zurück (etwa einen Lieferanten wieder auf Kunde). Ohne
 * IBAN und Bankverbindungen: Sie bleiben, wenn der Aufruf sie nicht nennt.
 */
function inputOf(contact: Contact) {
  const { kundennummer, name, strasse, plz, ort, land, email, telefon, ustId, leitwegId, defaultFormat, language, isCustomer, isSupplier } = contact;
  return {
    kundennummer: kundennummer ?? "",
    name,
    adresszusatz: contact.adresszusatz,
    strasse,
    plz,
    ort,
    land,
    email,
    telefon,
    ustId,
    leitwegId,
    defaultFormat,
    language,
    isCustomer,
    isSupplier,
    lieferantennummer: contact.lieferantennummer ?? "",
    unsereLieferantennummer: contact.unsereLieferantennummer,
    // Die Vorschrift nur mit ihrer Behandlung (#2512): So ändert ein PATCH die eine, ohne die andere zu verlieren
    taxTreatment: gespeicherteKontaktVorgabe(contact.taxTreatment),
    taxExemption: contact.taxExemption,
  };
}

/** Ein Kontakt samt seiner Tags für die Antwort */
async function contactWithTags(contact: Contact, baseUrl: string): Promise<ContactOut> {
  const tags = await tagsOfContacts([contact.id]);
  return contactOut(contact, baseUrl, tags.get(contact.id) ?? []);
}

const matches = (contact: Contact, needle: string) =>
  [contact.name, contact.email, contact.kundennummer ?? ""].some((field) => field.toLocaleLowerCase("de").includes(needle));

export async function listContactsHandler(request: ApiRequest): Promise<ApiResult> {
  const query = validate(contactQuerySchema, request.query);
  if ("failure" in query) return query.failure;
  const { q, archived, role, externalSource, externalId, limit, offset } = query.data;
  const needle = q?.toLocaleLowerCase("de");
  const all = (await listContacts(archived === "true", role)).filter(
    (contact) =>
      (!needle || matches(contact, needle)) &&
      (!externalSource || contact.externalSource === externalSource) &&
      (!externalId || contact.externalId === externalId),
  );
  const shown = all.slice(offset, offset + limit);
  const tags = await tagsOfContacts(shown.map((c) => c.id));
  return ok({ data: shown.map((c) => contactOut(c, request.baseUrl, tags.get(c.id) ?? [])), total: all.length, limit, offset });
}

export async function getContactHandler(request: ApiRequest): Promise<ApiResult> {
  const found = await getContact(request.params.id!);
  return found ? ok(await contactWithTags(found.contact, request.baseUrl)) : notFound("Kontakt nicht gefunden.");
}

/** Referenz aus der geprüften Eingabe: undefined ohne Angabe, null zum Entfernen (nur PATCH) */
function referenceOf({ externalSource, externalId }: { externalSource?: string | null; externalId?: string | null }): ContactReference | null | undefined {
  if (externalSource === undefined || externalId === undefined) return undefined;
  return externalSource === null || externalId === null ? null : { externalSource, externalId };
}

/**
 * Neuer Kontakt. Mit externer Referenz idempotent wie POST /rechnungen: Gibt es sie schon, kommt dieser Kontakt
 * unverändert mit 200 zurück statt eines Duplikats.
 */
export async function createContactHandler(request: ApiRequest): Promise<ApiResult> {
  const shape = validate(contactCreateSchema, request.body);
  if ("failure" in shape) return shape.failure;
  // Geprüft und bereinigt wird mit dem Schema der Oberfläche, auf den unveränderten Eingaben samt Vorgaben
  const input = validate(contactInputSchema, { ...CONTACT_DEFAULTS, ...(request.body as object) });
  if ("failure" in input) return input.failure;
  const reference = referenceOf(shape.data);
  const { contact, created } = reference
    ? await createContactForReference(request.actor, input.data, reference)
    : { contact: await createContact(request.actor, input.data), created: true };
  return ok(await contactWithTags(contact, request.baseUrl), created ? 201 : 200, { Location: `/api/v1/kontakte/${contact.id}` });
}

export const updateContactHandler = repeatWhenDraftChanged(update, "Der Kontakt");

async function update(request: ApiRequest): Promise<ApiResult | null> {
  const shape = validate(contactPatchSchema, request.body);
  if ("failure" in shape) return shape.failure;
  const found = await getContact(request.params.id!);
  if (!found) return notFound("Kontakt nicht gefunden.");
  const input = validate(contactInputSchema, { ...inputOf(found.contact), ...(request.body as object) });
  if ("failure" in input) return input.failure;
  const reference = referenceOf(shape.data);
  const owner = reference ? await findContactByReference(reference) : null;
  if (owner && owner.id !== found.contact.id) return fail("conflict", `Diese Referenz trägt schon der Kontakt „${owner.name}“.`, { existingId: owner.id });
  const { id, version } = found.contact;
  const saved = await updateContact(request.actor, id, input.data, reference, [], version).catch(async (error: unknown) => {
    // Inzwischen geändert oder gelöscht: von vorn am neuen Stand, sonst kämen die alten Werte der übrigen Felder zurück (#3989)
    if ((await getContact(id))?.contact.version !== version) return null;
    throw error;
  });
  return saved && ok(await contactWithTags(saved, request.baseUrl));
}
