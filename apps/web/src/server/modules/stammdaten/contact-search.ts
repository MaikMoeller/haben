import { type AnyColumn, and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { inEinerVon, likePattern, numberRank, unaccentIlike } from "../../../lib/search.ts";
import { db, schema } from "../../db/index.ts";
import { firstHits, runSearchParts, searchPart } from "../../db/search-parts.ts";
import { suchformIlike, suchformMuster } from "../../db/volltext.ts";

/* Kontakte suchen: Schnellsuche und Befehlspalette (#617) sowie der Filter der Kontaktliste */

export interface ContactHit {
  id: string;
  name: string;
  kundennummer: string | null;
  lieferantennummer: string | null;
  ort: string;
  isCustomer: boolean;
  isSupplier: boolean;
}

/** Kontakte als Teil der gemeinsamen Abfrage der Stammdaten (#617): Name, Kunden- oder Lieferantennummer, ohne archivierte */
export function contactsPart(query: string | { id: string }, limit = 5) {
  const contacts = schema.contacts;
  return searchPart(
    {
      id: contacts.id,
      name: contacts.name,
      kundennummer: contacts.kundennummer,
      lieferantennummer: contacts.lieferantennummer,
      ort: contacts.ort,
      isCustomer: contacts.isCustomer,
      isSupplier: contacts.isSupplier,
    },
    (fields) =>
      db
        .select(fields)
        .from(contacts)
        .where(and(isNull(contacts.archivedAt), typeof query === "string" ? contactSearchFilter(query) : eq(contacts.id, query.id)))
        .orderBy(
          ...(typeof query === "string" ? [sql`least(${numberRank(contacts.kundennummer, query)}, ${numberRank(contacts.lieferantennummer, query)})`] : []),
          asc(contacts.name),
        )
        .limit(limit + 1),
    (rows): { hits: ContactHit[]; more: boolean } => firstHits(rows, limit),
  );
}

/** Ein Kontakt für „Zuletzt angesehen“ in der Befehlspalette */
export async function searchContacts(query: string | { id: string }, limit = 5): Promise<{ hits: ContactHit[]; more: boolean }> {
  return (await runSearchParts({ contacts: contactsPart(query, limit) })).contacts;
}

/**
 * Suche über Name, Nummern, E-Mail, Ort, USt-IdNr. und Ansprechpartner; listFields nimmt für die Kontaktliste Telefon und
 * PLZ dazu. Die Ansprechpartner als eigene Abfrage von Ids (`inEinerVon`), damit die Felder des Kontakts ihre
 * Trigramm-Indizes behalten (#1051). Textfelder vergleichen in der Vergleichsform ohne Punkt, Bindestrich und
 * Leerzeichen („ABC“ findet „A.B.C.“, #3447); Datum, Betrag, Debitor-/Kreditornummer und IBAN-Ende bleiben wörtlich.
 */
export function contactSearchFilter(query: string, listFields = false) {
  const contacts = schema.contacts;
  const persons = schema.contactPersons;
  const pattern = likePattern(query);
  const muster = suchformMuster(query);
  const text = (spalte: AnyColumn) => (muster !== null ? suchformIlike(spalte, muster) : unaccentIlike(spalte, pattern));
  const eigene = or(
    text(contacts.name),
    text(contacts.kundennummer),
    text(contacts.lieferantennummer),
    text(contacts.email),
    text(contacts.ort),
    text(contacts.ustId),
    unaccentIlike(sql`${contacts.debitorNr}::text`, pattern),
    unaccentIlike(sql`${contacts.kreditorNr}::text`, pattern),
    /^\d{4,}$/.test(query) ? unaccentIlike(contacts.iban, `%${query}`) : undefined,
    listFields ? text(contacts.telefon) : undefined,
    listFields ? text(contacts.plz) : undefined,
  );
  return inEinerVon(contacts.id, [
    db.select({ id: contacts.id }).from(contacts).where(eigene),
    db
      .select({ id: persons.contactId })
      .from(persons)
      .where(or(text(persons.name), text(persons.email))),
  ]);
}
