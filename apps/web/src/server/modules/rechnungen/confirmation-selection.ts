import { alternativeMain, formatEuro, lineAmount, type QuoteLineKind } from "@haben/core";
import { asc, eq } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { confirmationCancellations, effectiveQuantity } from "./confirmation-cancelled.ts";
import { invoicedByPosition } from "./confirmation-invoiced.ts";
import { deliveredByConfirmation } from "./delivery-notes.ts";
import { orderLines } from "./quote-calculation.ts";
import type { Quote, QuoteLine } from "./quote-draft-schema.ts";

/*
 * Auftragsbestätigung aus dem Angebot mit ausgewählten Positionen und Teilmengen (#3182). Jede Zeile einer solchen
 * Bestätigung merkt sich in `quotePosition`, aus welcher Position des Angebots sie stammt; daraus folgt, was schon
 * bestätigt ist und ob sich zwei Bestätigungen überschneiden.
 */

/** Position des Angebots (Positionsnummer im Angebot) mit der bestätigten Menge in Tausendsteln */
export interface SelectedQuantity {
  position: number;
  quantity: number;
}

const ROW_LIMIT = 2_000_000_000;

/** Teilmenge: nicht jede Position des Auftrags in genau ihrer Menge */
export function isPartial(order: QuoteLine[], selection: SelectedQuantity[]): boolean {
  const chosen = new Map(selection.map((s) => [s.position, s.quantity]));
  return order.some((line) => chosen.get(line.position) !== line.quantity);
}

/** Was an der Auswahl nicht geht, sonst null. `order` sind die Positionen nach der Auswahl des Kunden */
export function selectionProblem(order: QuoteLine[], selection: SelectedQuantity[], quote: Pick<Quote, "discountAmount">): string | null {
  const byPosition = new Map(order.map((line) => [line.position, line]));
  const seen = new Set<number>();
  for (const { position, quantity } of selection) {
    const line = byPosition.get(position);
    if (!line) return `Position ${position} gehört nicht zum angenommenen Angebot.`;
    if (seen.has(position)) return `Position ${position} steht zweimal in der Bestätigung.`;
    seen.add(position);
    // Ein fester Rabatt gilt für die ganze Menge
    if (line.discountAmount !== null && quantity !== line.quantity) {
      return `Position ${position} hat einen festen Rabatt; sie lässt sich nur mit der ganzen Menge bestätigen.`;
    }
  }
  if (quote.discountAmount !== null && isPartial(order, selection)) {
    return "Das Angebot hat einen festen Gesamtrabatt; es lässt sich nur mit allen Positionen und Mengen bestätigen.";
  }
  const sum = selection.reduce((total, s) => total + Math.abs(lineAmount(s.quantity, byPosition.get(s.position)!.unitPrice)), 0);
  return sum > ROW_LIMIT ? `Die Zeilenbeträge dürfen zusammen höchstens ${formatEuro(ROW_LIMIT)} betragen.` : null;
}

/** Die ausgewählten Positionen des Auftrags mit ihrer Menge; Überschrift und Zwischensumme einer abgewählten gehen weiter (#2084) */
export function selectedLines(quote: Pick<Quote, "groupedNumbering">, lines: QuoteLine[], choices: number[], selection: SelectedQuantity[]): QuoteLine[] {
  const chosen = new Map(selection.map((s) => [s.position, s.quantity]));
  return orderLines(quote, lines, choices, (line) => chosen.has(line.position)).map((line) => ({ ...line, quantity: chosen.get(line.position)! }));
}

interface ConfirmedLine {
  position: number;
  quotePosition?: number;
  description: string;
  unit: string;
  unitPrice: number;
  quantity: number;
}

interface QuotedLine {
  position: number;
  kind: QuoteLineKind | null;
  description: string;
  unit: string;
  unitPrice: number;
  quantity: number;
}

/** Womit eine Bestätigung von vor #3182 ihre Zeile übernahm: Bezeichnung, Einheit, Preis und die volle Menge */
const sameContent = (a: Omit<QuotedLine, "position" | "kind">, b: Omit<QuotedLine, "position" | "kind">) =>
  a.description === b.description && a.unit === b.unit && a.unitPrice === b.unitPrice && a.quantity === b.quantity;

/** Feste Position ohne Alternative: stand auf jeder Bestätigung von vor #3182 */
const alwaysConfirmed = (quoted: QuotedLine[], line: QuotedLine) =>
  !line.kind && !quoted.some((other) => other.kind === "alternative" && alternativeMain(quoted, other.position) === line.position);

/**
 * Position im Angebot je Zeile einer Bestätigung. Bestätigungen von vor #3182 nennen sie nicht und werden über den Inhalt
 * zugeordnet, jede Position höchstens einmal, immer bestätigte zuerst. Bleiben nach ihnen Zeilen übrig und passen mehr
 * Positionen als Zeilen, ist die Zuordnung nur eine Anzeige (`ambiguous`).
 */
function quotePositions(lines: ConfirmedLine[], quoted: QuotedLine[]): { positions: (number | undefined)[]; ambiguous: boolean } {
  const used = new Set(lines.flatMap((line) => line.quotePosition ?? []));
  const rank = (line: QuotedLine) => (alwaysConfirmed(quoted, line) ? 0 : line.kind ? 2 : 1);
  const preferred = [...quoted].sort((a, b) => rank(a) - rank(b));
  const positions = lines.map((line) => {
    if (line.quotePosition !== undefined) return line.quotePosition;
    const match = preferred.find((q) => !used.has(q.position) && sameContent(q, line));
    if (match) used.add(match.position);
    return match?.position;
  });
  const ambiguous = lines.some((line) => {
    if (line.quotePosition !== undefined) return false;
    const matches = quoted.filter((q) => sameContent(q, line));
    const count = lines.filter((other) => sameContent(other, line)).length;
    return matches.length > count && count > matches.filter((q) => alwaysConfirmed(quoted, q)).length;
  });
  return { positions, ambiguous };
}

/** Positionen des Angebots und, je Bestätigung dazu, die bestätigten Mengen je Position, nach ihrem Storno (#4707) nur die gelieferten */
export async function confirmedByQuote(quoteId: string, q: Db | Tx = db) {
  const lines = schema.quoteLines;
  const table = schema.orderConfirmations;
  const quoted = await q.select().from(lines).where(eq(lines.quoteId, quoteId)).orderBy(asc(lines.position));
  const rows = await q.select({ id: table.id, document: table.document }).from(table).where(eq(table.quoteId, quoteId));
  const cancelled = await confirmationCancellations(
    q,
    rows.map((row) => row.id),
  );
  const delivered = await deliveredByConfirmation(q, [...cancelled.keys()]);
  const confirmations = rows.map(({ id, document }) => {
    const { positions, ambiguous } = quotePositions(document.lines, quoted);
    const confirmed = document.lines.flatMap((line, i) =>
      positions[i] === undefined
        ? []
        : [
            {
              position: positions[i],
              documentPosition: line.position,
              quantity: effectiveQuantity(line.quantity, delivered.get(`${id}:${line.position}`) ?? 0, cancelled.has(id)),
            },
          ],
    );
    // Eine Zeile ohne sichere Zuordnung könnte jede Position sein
    return { id, lines: confirmed, cancelled: cancelled.has(id), unassigned: ambiguous || confirmed.length < document.lines.length };
  });
  return { quoted, confirmations };
}

/**
 * Bestätigte Zeilen über alle Bestätigungen des Angebots. Was eine stornierte ohne Lieferschein berechnet hat, zählt weiter: Neu
 * bestätigt ließe es sich nicht noch einmal abrechnen (`overlappingConfirmations`).
 */
async function confirmedLines(quoteId: string, q: Db | Tx) {
  const { quoted, confirmations } = await confirmedByQuote(quoteId, q);
  const confirmed: SelectedQuantity[] = [];
  for (const { id, lines, cancelled } of confirmations) {
    const billed = cancelled ? await billedQuantities(q, id, { finalOnly: false }) : () => 0;
    confirmed.push(...lines.map(({ position, documentPosition, quantity }) => ({ position, quantity: Math.max(quantity, billed(documentPosition)) })));
  }
  return { quoted, confirmed: confirmed.filter((line) => line.quantity > 0) };
}

/** Bestätigte Menge je Position des Angebots über alle seine Bestätigungen */
export async function confirmedQuantities(quoteId: string, q: Db | Tx = db): Promise<Map<number, number>> {
  const sums = new Map<number, number>();
  for (const { position, quantity } of (await confirmedLines(quoteId, q)).confirmed) sums.set(position, (sums.get(position) ?? 0) + quantity);
  return sums;
}

/** Eine Alternative zählt wie ihre Hauptposition */
const groupOf = (quoted: QuotedLine[], position: number) =>
  quoted.find((line) => line.position === position)?.kind === "alternative" ? (alternativeMain(quoted, position) ?? position) : position;

/** Positionen, zu denen schon eine andere Variante bestätigt ist: die Hauptposition oder eine andere Alternative */
export async function positionsWithOtherVariant(quoteId: string, q: Db | Tx = db): Promise<(position: number) => boolean> {
  const { quoted, confirmed } = await confirmedLines(quoteId, q);
  return (position) => confirmed.some(({ position: other }) => other !== position && groupOf(quoted, other) === groupOf(quoted, position));
}

/** Welche Rechnungen neben den bestätigten Mengen zählen: festgeschrieben oder auch Entwürfe, `invoiceId` wird gerade festgeschrieben */
export interface Billing {
  finalOnly: boolean;
  invoiceId?: string;
}

/** Berechnete Menge je Position einer Bestätigung */
async function billedQuantities(q: Db | Tx, confirmationId: string, { finalOnly, invoiceId }: Billing) {
  const all = await invoicedByPosition(q, confirmationId);
  const without = invoiceId ? await invoicedByPosition(q, confirmationId, invoiceId) : all;
  return (position: number) => {
    const drafts = all.drafts.get(position) ?? 0;
    const counted = finalOnly ? drafts - (without.drafts.get(position) ?? 0) : drafts;
    return (all.final.get(position) ?? 0) + counted;
  };
}

/**
 * Welche der `others` sich nicht neben `confirmationId` abrechnen lassen: Zusammen umfassen sie an einer Position mehr, als
 * angeboten ist, sie sind dann Fassungen derselben Bestellung. Je Position zählt die bestätigte Menge, die berechnete, wenn sie
 * höher ist; eine Alternative anteilig an ihrer angebotenen Menge wie ihre Hauptposition. Bleiben sie zusammen im Angebot, sind
 * es Teilaufträge. Lässt sich eine Zeile keiner Position zuordnen, gilt jede als überschneidend.
 */
export async function overlappingConfirmations(
  quoteId: string,
  confirmationId: string,
  others: string[],
  billing: Billing,
  q: Db | Tx = db,
): Promise<string[]> {
  if (others.length === 0) return [];
  const { quoted, confirmations } = await confirmedByQuote(quoteId, q);
  const involved = [confirmationId, ...others].map((id) => confirmations.find((c) => c.id === id)!);
  if (involved.some((c) => c.unassigned)) return others;
  const shares = new Map(
    await Promise.all(
      involved.map(async ({ id, lines }) => {
        const billed = await billedQuantities(q, id, billing);
        const list = lines.map((line) => ({
          group: groupOf(quoted, line.position),
          share: Math.max(line.quantity, billed(line.documentPosition)) / (quoted.find((l) => l.position === line.position)?.quantity ?? line.quantity),
        }));
        // Anteil 0: an dieser Position ganz storniert (#4707)
        return [id, list.filter((s) => s.share > 0)] as const;
      }),
    ),
  );
  const own = shares.get(confirmationId)!;
  const all = [...shares.values()].flat();
  // Toleranz für Anteile wie 1/3 + 2/3
  const exceeded = new Set(own.map((s) => s.group).filter((g) => all.filter((s) => s.group === g).reduce((sum, s) => sum + s.share, 0) > 1 + 1e-9));
  return others.filter((id) => shares.get(id)!.some((s) => exceeded.has(s.group)));
}
