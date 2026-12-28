import { kontaktReferenzen } from "../../../lib/referenzen.ts";
import { referenzenFuerNeuenKunden, texteNachKundenwechsel } from "../rechnungen/index.ts";
import type { Contact } from "../stammdaten/index.ts";

/** Vorgaben eines Kunden wie im Rechnungseditor (chooseContact): sein Format, mit Leitweg-ID XRechnung, seine Sprache, Bestellung und Vertrag (#688) */
export function contactDefaults(contact: Contact | undefined) {
  if (!contact) return {};
  const format = contact.defaultFormat ?? (contact.leitwegId ? "xrechnung-cii" : null);
  return { ...(format ? { format } : {}), language: contact.language, ...kontaktReferenzen(contact) };
}

/** Bekommt ein Entwurf einen anderen Kunden: die Standardtexte seines Markenprofils (#245), Bestellung und Vertrag (#688), wie im Editor */
export async function vorgabenNachKundenwechsel(
  art: Parameters<typeof texteNachKundenwechsel>[0],
  beleg: Parameters<typeof texteNachKundenwechsel>[1] & Parameters<typeof referenzenFuerNeuenKunden>[0],
  contactId: string | null,
) {
  return { ...(await texteNachKundenwechsel(art, beleg, contactId)), ...(await referenzenFuerNeuenKunden(beleg, contactId)) };
}
