import { computeInvoice, countsInTotal } from "@haben/core";
import { and, desc, eq, notExists, or, sql } from "drizzle-orm";
import { ARCHIVANGEBOT_REFERENZ } from "../../../lib/auftraege.ts";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import {
  createOrderConfirmationInTransaction,
  createQuoteDraftInTransaction,
  directConfirmationSchema,
  findQuoteIdByReference,
  newQuoteDefaults,
  quoteDraftSchema,
} from "../rechnungen/index.ts";
import { contactRoleProblem, kontaktMarkenprofil, listContactChoices, loadCompany } from "../stammdaten/index.ts";

type Decision = "accepted" | "declined";
const quoteSource = ARCHIVANGEBOT_REFERENZ;
const referenceFor = (id: string) => ({ externalSource: quoteSource, externalId: id });
const orders = schema.legacyOrderDocuments;
const imports = schema.externalImports;
const decisions = schema.legacyQuoteDecisions;
const confirmations = schema.orderConfirmations;
const quotes = schema.quotes;

/** Externe Angebote in derselben Liste zeigen. Die belegte Quellidentität zählt, nicht die Nummer. */
export function listImportedQuotes() {
  const active = db
    .select({ id: quotes.id })
    .from(quotes)
    .where(
      or(
        and(eq(quotes.externalSource, imports.source), eq(quotes.externalId, imports.externalId)),
        and(eq(quotes.externalSource, quoteSource), eq(quotes.externalId, sql`${orders.id}::text`)),
      ),
    );
  return db
    .select({
      id: orders.id,
      number: orders.number,
      customer: orders.contactName,
      issueDate: orders.date,
      validUntil: sql<string | null>`${orders.raw}->>'validUntil'`,
      gross: orders.gross,
      currency: orders.currency,
      status: sql<string>`coalesce(${decisions.decision}, ${orders.status})`,
    })
    .from(orders)
    .innerJoin(imports, and(eq(imports.orderDocumentId, orders.id), eq(imports.kind, "quote")))
    .leftJoin(decisions, eq(decisions.id, orders.id))
    .where(and(eq(orders.kind, "AN"), notExists(active)))
    .orderBy(desc(orders.date), desc(orders.number), desc(orders.id));
}

async function lookup(id: string, database: typeof db | Tx = db) {
  const [row] = await database
    .select({ order: orders, decision: decisions.decision, decidedAt: decisions.createdAt, nativeId: quotes.id })
    .from(orders)
    .innerJoin(imports, and(eq(imports.orderDocumentId, orders.id), eq(imports.kind, "quote")))
    .leftJoin(decisions, eq(decisions.id, orders.id))
    .leftJoin(quotes, and(eq(quotes.externalSource, imports.source), eq(quotes.externalId, imports.externalId)))
    .where(and(eq(orders.id, id), eq(orders.kind, "AN")));
  return row;
}

async function existingConfirmation(id: string, database: typeof db | Tx = db) {
  const [row] = await database
    .select({ id: confirmations.id, number: confirmations.number })
    .from(confirmations)
    .where(and(eq(confirmations.externalSource, quoteSource), eq(confirmations.externalId, id)));
  return row ?? null;
}

async function lockQuote(tx: Tx, id: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('haben.archivangebot'), hashtext(${id}))`);
  const row = await lookup(id, tx);
  if (!row) throw new UserError("Das importierte Angebot wurde nicht gefunden.");
  return row;
}

function hasInvoice(raw: Record<string, unknown>) {
  return Array.isArray(raw.relatedObjects) && raw.relatedObjects.some((item) => item && typeof item === "object" && item.kind === "invoice");
}

type Order = typeof orders.$inferSelect;

function canConfirmOrder(status: Order["status"], decision: Decision | null) {
  return (status === "open" || status === "accepted") && decision !== "declined";
}

/** Unstrukturierte Fremdpositionen und nicht belegte Steuersätze nicht als neue Belegdaten übernehmen. */
function archivQuoteLines(order: Pick<Order, "raw" | "currency" | "net" | "tax" | "gross">, kleinunternehmer: boolean) {
  if (order.currency !== "EUR" || !Array.isArray(order.raw.positions) || (kleinunternehmer && order.tax !== 0)) return null;
  const lines = quoteDraftSchema.shape.lines.safeParse(
    order.raw.positions.map((line) => {
      if (!line || typeof line !== "object") return line;
      return kleinunternehmer && !("taxRate" in line) ? { ...line, taxRate: 0 } : line;
    }),
  );
  if (!lines.success || lines.data.length === 0 || !lines.data.every((line) => line.description.trim())) return null;
  if (kleinunternehmer && lines.data.some((line) => line.taxRate !== 0)) return null;
  const { totals } = computeInvoice(lines.data.filter(countsInTotal), "netto");
  if (totals.net !== order.net || totals.tax !== order.tax || totals.gross !== order.gross) return null;
  // Artikelbilder (#3342) gibt es nur in Angeboten aus Haben; das Schema der Auftragsbestätigung ist streng und lehnt die Felder ab
  return lines.data.map(({ imageSha256: _bild, hideImage: _ohneBild, ...line }) => line);
}

export async function archivQuoteWork(id: string) {
  id = id.toLowerCase();
  const row = await lookup(id);
  if (!row) return null;
  const { order, decision, decidedAt } = row;
  const [confirmation, draftId, company] = await Promise.all([existingConfirmation(id), findQuoteIdByReference(referenceFor(id)), loadCompany()]);
  const lines = archivQuoteLines(order, company.kleinunternehmer);
  const invoice = hasInvoice(order.raw);
  const continuationId = row.nativeId ?? draftId;
  const canConfirm = canConfirmOrder(order.status, decision) && !invoice && !confirmation && !continuationId;
  const contactId = order.contactId && !(await contactRoleProblem(db, order.contactId, "kunde")) ? order.contactId : null;
  return {
    decision,
    decidedAt,
    confirmation,
    draftId: continuationId ?? null,
    canDecide: order.status === "open" && decision === null && !confirmation && !continuationId,
    canConfirm: canConfirm && Boolean(lines?.every((line) => line.kind === null || line.kind === "optional")),
    invoice,
    linesUsable: lines !== null,
    positions: lines?.map(({ description, detail, quantity, unit, kind }) => ({ description, detail, quantity, unit, kind })) ?? [],
    contactId,
    contacts: canConfirm && !contactId ? await listContactChoices("kunde") : [],
    options:
      lines?.flatMap((line, i) =>
        line.kind === "optional" ? [{ position: i + 1, description: line.description, gross: computeInvoice([line], "netto").totals.gross }] : [],
      ) ?? [],
  };
}

async function decide(tx: Tx, id: string, current: Decision | null, decision: Decision) {
  if (current === decision) return;
  if (current !== null) throw new UserError("Für dieses Angebot wurde die Antwort bereits erfasst.");
  await tx.insert(decisions).values({ id, decision });
}

export async function decideArchivQuote(actor: string, id: string, decision: Decision) {
  id = id.toLowerCase();
  await withActor(actor, async (tx) => {
    const row = await lockQuote(tx, id);
    if (row.nativeId || (await findQuoteIdByReference(referenceFor(id), tx))) {
      throw new UserError("Die Antwort wird am übernommenen Angebot erfasst.");
    }
    if (row.order.status !== "open") throw new UserError("Nur offen importierte Angebote können entschieden werden.");
    await decide(tx, id, row.decision, decision);
  });
}

export async function copyArchivQuote(actor: string, id: string, today: string) {
  id = id.toLowerCase();
  return withActor(actor, async (tx) => {
    const row = await lockQuote(tx, id);
    const reference = referenceFor(id);
    const draftId = row.nativeId ?? (await findQuoteIdByReference(reference, tx));
    if (draftId) return draftId;
    if (await existingConfirmation(id, tx)) throw new UserError("Zu diesem Angebot gibt es bereits eine Auftragsbestätigung.");
    const contactId = row.order.contactId;
    const isCustomer = contactId && !(await contactRoleProblem(tx, contactId, "kunde"));
    const defaults = await newQuoteDefaults(today, isCustomer ? await kontaktMarkenprofil(tx, contactId) : null, tx);
    const lines = archivQuoteLines(row.order, defaults.taxTreatment === "kleinunternehmer");
    const draft = await createQuoteDraftInTransaction(
      tx,
      {
        ...defaults,
        contactId: isCustomer ? contactId : null,
        note: lines && typeof row.order.raw.note === "string" ? row.order.raw.note : defaults.note,
        lines: lines ?? [],
      },
      reference,
    );
    return draft.id;
  });
}

export async function confirmArchivQuote(actor: string, id: string, today: string, selected: number[], contactId: string | null) {
  id = id.toLowerCase();
  return withActor(actor, async (tx) => {
    const { order, decision, nativeId } = await lockQuote(tx, id);
    const existing = await existingConfirmation(id, tx);
    if (existing) return existing;
    if (!canConfirmOrder(order.status, decision) || nativeId || hasInvoice(order.raw) || (await findQuoteIdByReference(referenceFor(id), tx))) {
      throw new UserError("Zu diesem Angebot kann keine neue Auftragsbestätigung erstellt werden.");
    }
    const company = await loadCompany(tx);
    const original = archivQuoteLines(order, company.kleinunternehmer);
    if (!original || original.some((line) => line.kind !== null && line.kind !== "optional")) {
      throw new UserError("Die Positionen sind nicht eindeutig übernehmbar. Prüfe das Original und übernimm es bei Bedarf als Entwurf.");
    }
    if (new Set(selected).size !== selected.length || selected.some((n) => original[n - 1]?.kind !== "optional")) {
      throw new UserError("Die Auswahl der optionalen Positionen ist ungültig.");
    }
    const customer = order.contactId && !(await contactRoleProblem(tx, order.contactId, "kunde")) ? order.contactId : contactId;
    if (!customer) throw new UserError("Wähle einen Kunden für die Auftragsbestätigung.");
    const lines = original.flatMap(({ kind, ...line }, i) => (kind === null || selected.includes(i + 1) ? [line] : []));
    const input = directConfirmationSchema.parse({ contactId: customer, lines, priceMode: "netto" });
    const { confirmation } = await createOrderConfirmationInTransaction(
      tx,
      input,
      today,
      { reference: referenceFor(id) },
      { number: order.number, issueDate: order.date },
    );
    if (order.status === "open") await decide(tx, id, decision, "accepted");
    return { id: confirmation.id, number: confirmation.number };
  });
}
