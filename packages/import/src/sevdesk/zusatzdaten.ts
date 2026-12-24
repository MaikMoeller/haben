import type { SevContactCustomField, SevContactCustomFieldSetting, SevFeed, SevTag, SevTagRelation } from "./types-zusatzdaten.ts";

/*
 * Tags, eigene Kontaktfelder und Verlauf aus sevDesk (#2377, #2378). Die Antworten kommen unverändert
 * ins Archiv, und diese Funktionen lesen sie für Jahresexport, Belegansicht und die Tags an Kontakten. Zugeordnet wird
 * über die Kennung in sevDesk: `objectName/id` wie in `object` von TagRelation und Feed.
 */

/** Typ eines Verlaufseintrags mit Freitext einer Person (Notiz); alle übrigen schreibt sevDesk selbst (belegt am Testkonto) */
export const SEV_FEED_NOTE = "1";
/** „… als neue Organisation hinzugefügt“, Text "null" */
export const SEV_FEED_CONTACT_CREATED = "2";

/** Schlüssel eines Objekts in sevDesk, etwa "Voucher/123" */
export function sevObjectKey(objectName: string, id: string | number): string {
  return `${objectName}/${id}`;
}

const VOUCHER_KINDS: Record<string, string> = { invoice: "Invoice", creditnote: "CreditNote", voucher: "Voucher" };

/** Objekt in sevDesk zu einem archivierten Beleg (Kennung "invoice/1", "creditnote/1" oder "voucher/1"), sonst null */
export function sevObjectKeyOfVoucher(archiveId: string): string | null {
  const slash = archiveId.indexOf("/");
  const kind = VOUCHER_KINDS[archiveId.slice(0, slash)];
  const id = archiveId.slice(slash + 1);
  return slash > 0 && kind && id ? sevObjectKey(kind, id) : null;
}

/** Namen der Tags je Objekt, sortiert und ohne Doppelte; eine Zuordnung zu einem unbekannten Tag fällt weg */
export function sevTagNamesByObject(tags: readonly SevTag[], relations: readonly SevTagRelation[]): Map<string, string[]> {
  const names = new Map(tags.flatMap((t) => (t.name?.trim() ? [[String(t.id), t.name.trim()] as const] : [])));
  const byObject = new Map<string, Set<string>>();
  for (const relation of relations) {
    const name = relation.tag ? names.get(String(relation.tag.id)) : undefined;
    if (!name || !relation.object?.objectName) continue;
    const key = sevObjectKey(relation.object.objectName, relation.object.id);
    byObject.set(key, (byObject.get(key) ?? new Set()).add(name));
  }
  return new Map([...byObject].map(([key, set]) => [key, [...set].sort((a, b) => a.localeCompare(b, "de"))]));
}

export interface SevContactFieldValue {
  /** Kennung des Kontakts in sevDesk */
  contactId: string;
  name: string;
  value: string;
}

/** Werte eigener Kontaktfelder mit dem Namen aus der Einstellung; ohne Einstellung „Feld <id>“, leere Werte fallen weg */
export function sevContactFieldValues(fields: readonly SevContactCustomField[], settings: readonly SevContactCustomFieldSetting[]): SevContactFieldValue[] {
  const names = new Map(settings.map((s) => [String(s.id), s.name?.trim() || `Feld ${s.id}`]));
  return fields.flatMap((f) => {
    const value = f.value?.trim();
    if (!value || !f.contact) return [];
    const settingId = f.contactCustomFieldSetting ? String(f.contactCustomFieldSetting.id) : "";
    return [{ contactId: String(f.contact.id), name: names.get(settingId) ?? `Feld ${settingId || f.id}`, value }];
  });
}

export interface SevFeedEntry {
  externalId: string;
  /** Stand in sevDesk (`update`, sonst `create`); eine bearbeitete Notiz kommt als weitere Fassung an */
  sourceUpdated: string;
  objectName: string;
  objectId: string;
  typeId: string;
  /** Kalendertag von `create`, wie sevDesk ihn in deutscher Zeit schreibt */
  date: string | null;
  /** Text; sevDesk schreibt bei Einträgen ohne Text "null" */
  text: string | null;
  userId: string | null;
}

/** Verlaufseintrag mit den Spalten fürs Archiv; null ohne Objekt oder Typ */
export function mapSevFeed(raw: SevFeed): SevFeedEntry | null {
  if (!raw.object?.objectName || raw.object.id == null || raw.type?.id == null) return null;
  const date = /^\d{4}-\d{2}-\d{2}/.exec(raw.create ?? "")?.[0] ?? null;
  const text = raw.text == null || raw.text === "null" ? null : raw.text;
  return {
    externalId: String(raw.id),
    sourceUpdated: raw.update ?? raw.create ?? "",
    objectName: raw.object.objectName,
    objectId: String(raw.object.id),
    typeId: String(raw.type.id),
    date,
    text,
    userId: raw.user?.id == null ? null : String(raw.user.id),
  };
}

/** Bezeichnung des Typs im Export: Notiz, Kontakt angelegt, sonst Systemeintrag mit der Nummer von sevDesk */
export function sevFeedTypeLabel(typeId: string): string {
  if (typeId === SEV_FEED_NOTE) return "Notiz";
  if (typeId === SEV_FEED_CONTACT_CREATED) return "Kontakt angelegt";
  return "Systemeintrag";
}
