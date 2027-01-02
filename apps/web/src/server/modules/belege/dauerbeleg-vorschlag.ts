import { addMonthsAnchored, bekannteIbans, folgezeitraum, gegenparteiSchluessel } from "@haben/core";
import { eq, inArray } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { DocumentError } from "./document-error.ts";

/*
 * „Wiederkehrende Rechnung?“ am Beleg (#4479): Umfasst der Leistungszeitraum ein Jahr und gibt es zum Lieferanten keinen
 * Dauerbeleg, bietet Haben ihn an, solange nicht auch das Jahr danach vorbei ist. „Nicht mehr vorschlagen“ gilt für den Lieferanten und steht in derselben Tabelle wie bei
 * den regelmäßigen Abbuchungen (#4063): Wer es dort zur IBAN des Lieferanten gewählt hat, bekommt auch hier keinen Vorschlag.
 */

const nameSchluessel = (name: string | null | undefined) => gegenparteiSchluessel({ counterpartyName: name ?? "", counterpartyIban: null });

/** Name am Beleg und am Kontakt, dazu die bekannten IBANs, wie `recurring_document_dismissals` sie führt */
async function lieferantSchluessel(doc: { supplierName: string; supplierContactId: string | null }): Promise<{ namen: string[]; ibans: string[] }> {
  const c = schema.contacts;
  const [kontakt] = doc.supplierContactId
    ? await db.select({ name: c.name, iban: c.iban, bankverbindungen: c.bankverbindungen }).from(c).where(eq(c.id, doc.supplierContactId))
    : [];
  const vorhanden = (werte: (string | null)[]) => [...new Set(werte.filter((wert) => wert !== null))];
  return {
    namen: vorhanden([nameSchluessel(doc.supplierName), nameSchluessel(kontakt?.name)]),
    ibans: vorhanden(kontakt ? bekannteIbans(kontakt).map((iban) => gegenparteiSchluessel({ counterpartyName: "", counterpartyIban: iban })) : []),
  };
}

/** Dauerbelege jeden Stands: Auch einen pausierten oder beendeten setzt man fort, statt ihn neu anzulegen */
async function hatDauerbeleg(contactId: string | null, namen: readonly string[]): Promise<boolean> {
  const r = schema.recurringDocuments;
  const rows = await db
    .select({ contactId: r.supplierContactId, supplierName: r.supplierName, contactName: schema.contacts.name })
    .from(r)
    .leftJoin(schema.contacts, eq(schema.contacts.id, r.supplierContactId));
  return rows.some(
    (d) => (contactId !== null && d.contactId === contactId) || [d.supplierName, d.contactName].some((name) => namen.includes(nameSchluessel(name) ?? "")),
  );
}

/** Der Zeitraum danach läuft noch oder kommt erst; ist auch er ohne Dauerbeleg vorbei, ist der Vertrag meist beendet */
function jahrDanachOffen(folge: ReturnType<typeof folgezeitraum>, heute: string): boolean {
  return folge?.recurrence === "P1Y" && heute < addMonthsAnchored(folge.nextDate, 12, Number(folge.nextDate.slice(8, 10)));
}

export async function dauerbelegVorschlagen(
  doc: { supplierName: string; supplierContactId: string | null; serviceFrom: string | null; serviceTo: string | null },
  heute: string,
): Promise<boolean> {
  if (!jahrDanachOffen(folgezeitraum(doc.serviceFrom, doc.serviceTo), heute)) return false;
  const { namen, ibans } = await lieferantSchluessel(doc);
  if (namen.length === 0 || (await hatDauerbeleg(doc.supplierContactId, namen))) return false;
  const d = schema.recurringDocumentDismissals;
  const abgelehnt = await db
    .select({ id: d.id })
    .from(d)
    .where(inArray(d.counterparty, [...namen, ...ibans]))
    .limit(1);
  return abgelehnt.length === 0;
}

/** „Nicht mehr vorschlagen“ am Beleg: gilt für alle Rechnungen dieses Lieferanten; ein zweites Mal ändert nichts */
export async function dauerbelegZurRechnungNichtVorschlagen(actor: string, documentId: string): Promise<void> {
  const [doc] = await db
    .select({ supplierName: schema.documents.supplierName, supplierContactId: schema.documents.supplierContactId })
    .from(schema.documents)
    .where(eq(schema.documents.id, documentId));
  const namen = doc ? (await lieferantSchluessel(doc)).namen : [];
  if (namen.length === 0) throw new DocumentError("Der Beleg nennt keinen Lieferanten.");
  await withActor(actor, async (tx) => {
    await tx
      .insert(schema.recurringDocumentDismissals)
      .values(namen.map((counterparty) => ({ counterparty })))
      .onConflictDoNothing();
  });
}
