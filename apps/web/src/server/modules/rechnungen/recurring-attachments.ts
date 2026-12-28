import { and, asc, eq, inArray } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { attachStoredToInvoice } from "./attachments.ts";
import { attachmentStore, lockFilesFirst, type Attachment } from "./attachment-store.ts";
import { insertDraft } from "./invoice-drafts.ts";
import { RecurringChanged, RecurringError } from "./recurring-error.ts";
import { type Teil, zusammenfassen } from "./recurring-merge.ts";

/**
 * Anhänge an der Vorlage einer wiederkehrenden Rechnung (#2165): gleichbleibende wie AGB für jede Rechnung, und solche für
 * einen Zeitraum wie der Leistungsnachweis des Monats nur für die nächste. Der Lauf hängt sie an die Rechnung des Termins,
 * dort gelten sie wie jeder andere Anhang (attachments.ts). Ändert sich die Vorlage, bleiben bestehende Rechnungen, wie sie sind.
 */

const t = schema.recurringInvoiceAttachments;

/** Sperrt die Vorlage: Anhänge ändern und der Lauf (createRecurringDraft) warten so aufeinander */
async function lockTemplate(tx: Tx, id: string): Promise<{ updatedAt: Date }> {
  const r = schema.recurringInvoices;
  const [found] = await tx.select({ updatedAt: r.updatedAt }).from(r).where(eq(r.id, id)).for("update");
  if (!found) throw new RecurringError("Vorlage nicht gefunden.");
  return found;
}

/** Beide Arten in einer Tabelle: Dieselbe Datei hängt nur einmal, und die Höchstzahl gilt zusammen, weil alle an eine Rechnung kommen */
const storeFor = (nextOnly: boolean) =>
  attachmentStore({
    kind: null,
    table: t,
    owner: t.recurringId,
    ownerValues: (recurringId) => ({ recurringId, nextOnly }),
    lockDraft: lockTemplate,
    fail: (message) => new RecurringError(message),
    perOwner: "je Vorlage",
    ofOwner: "zu dieser Vorlage",
  });

const always = storeFor(false);

/** Hängt eine PDF-Datei an die Vorlage, die jede Rechnung bekommt */
export const addRecurringAttachment = always.add;

/** Hängt eine PDF-Datei an die Vorlage, die nur die nächste Rechnung bekommt */
export const addNextInvoiceAttachment = storeFor(true).add;

/** Nimmt einen Anhang beider Arten von der Vorlage; Rechnungen, die ihn schon haben, behalten ihn samt Datei */
export const removeRecurringAttachment = always.remove;

/** Datei eines Anhangs beider Arten zum Ansehen und Herunterladen */
export const loadRecurringAttachment = always.load;

/** Dateien der Anhänge einer Vorlage, bevor sie gelöscht wird */
export const recurringAttachmentFiles = always.files;

export async function listRecurringAttachments(recurringId: string): Promise<(Attachment & { nextOnly: boolean })[]> {
  return db
    .select({ id: t.id, filename: t.filename, size: t.size, sha256: t.sha256, createdAt: t.createdAt, nextOnly: t.nextOnly })
    .from(t)
    .where(eq(t.recurringId, recurringId))
    .orderBy(asc(t.createdAt), asc(t.id));
}

/** Ob der Termin der Vorlage schon in einer Rechnung steckt, als erste oder als zusammengefasste weitere (#2462) */
export async function terminAngelegt(q: Db | Tx, recurringId: string, date: string): Promise<boolean> {
  const { invoices: i, recurringInvoiceMerges: m } = schema;
  const [eigene] = await q
    .select({ id: i.id })
    .from(i)
    .where(and(eq(i.recurringId, recurringId), eq(i.recurringDate, date)));
  if (eigene) return true;
  const [weitere] = await q
    .select({ id: m.id })
    .from(m)
    .where(and(eq(m.recurringId, recurringId), eq(m.recurringDate, date)));
  return weitere !== undefined;
}

/**
 * Legt den Entwurf eines Termins samt den Anhängen seiner Vorlagen an, in einer Transaktion: Was nur für die nächste
 * Rechnung gilt, verlässt dabei die Vorlage, bleibt aber dort, wenn der Entwurf nicht entsteht. Der Lauf hat die Vorlagen
 * vorher gelesen und verschickt dazwischen vielleicht noch andere Rechnungen; wurde eine seither gespeichert, wirft dies
 * RecurringChanged. Sonst bekäme etwa der alte Kunde den Anhang, der für den neuen gedacht ist. Was ein gleichzeitiger
 * Lauf schon angelegt hat, fällt weg; bleibt nichts, ist das Ergebnis null.
 */
export async function createRecurringDraft(
  actor: string,
  teile: readonly Teil[],
  recurringDate: string,
): Promise<{ id: string; vorlagen: Teil["vorlage"][] } | null> {
  return withActor(actor, async (tx) => {
    // Immer in derselben Reihenfolge sperren, sonst warten zwei Läufe aufeinander
    for (const { vorlage } of [...teile].sort((a, b) => a.vorlage.id.localeCompare(b.vorlage.id))) {
      const { updatedAt } = await lockTemplate(tx, vorlage.id);
      if (updatedAt.getTime() !== vorlage.updatedAt.getTime()) throw new RecurringChanged("Die Vorlage wurde inzwischen geändert.");
    }
    const offen: Teil[] = [];
    for (const teil of teile) if (!(await terminAngelegt(tx, teil.vorlage.id, recurringDate))) offen.push(teil);
    const [erste, ...weitere] = offen;
    if (!erste) return null;
    const attachments = await anhaengeDer(tx, offen);
    await lockFilesFirst(tx, attachments);
    const { id } = await insertDraft(tx, zusammenfassen(offen), { recurringId: erste.vorlage.id, recurringDate });
    if (weitere.length > 0) {
      await tx.insert(schema.recurringInvoiceMerges).values(weitere.map((teil) => ({ invoiceId: id, recurringId: teil.vorlage.id, recurringDate })));
    }
    await attachStoredToInvoice(tx, id, attachments);
    const ids = offen.map((teil) => teil.vorlage.id);
    await tx.delete(t).where(and(inArray(t.recurringId, ids), eq(t.nextOnly, true)));
    return { id, vorlagen: offen.map((teil) => teil.vorlage) };
  });
}

/** Die Anhänge aller Vorlagen, dieselbe Datei nur einmal: An einer Rechnung hängt sie höchstens einmal */
export async function anhaengeDer(q: Db | Tx, teile: readonly Teil[]): Promise<Attachment[]> {
  const jeDatei = new Map<string, Attachment>();
  for (const { vorlage } of teile) {
    for (const anhang of await always.list(vorlage.id, q)) if (!jeDatei.has(anhang.sha256)) jeDatei.set(anhang.sha256, anhang);
  }
  return [...jeDatei.values()];
}
