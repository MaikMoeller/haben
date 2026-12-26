import {
  type BasisPoints,
  type Cents,
  type ExpenseCategory,
  gelernteBezahlung,
  gelerntePositionen,
  mostFrequent,
  nurEineKategorie,
  positionsText,
  PRIVATENTNAHME,
  type Zahlweg,
} from "@haben/core";
import { and, eq, isNotNull, ne, type SQL, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { documentNotCancelled } from "../../db/document-cancelled.ts";
import type { ExtractedFields } from "./extraction.ts";
import { lieferantGleich, lieferantZumVergleich, type LieferantZumVergleich } from "./vergleichswerte.ts";

/*
 * Vorschläge für einen Beleg aus den gebuchten Belegen desselben Lieferanten (#295), ohne KI-Modell: Kategorie und
 * Bezahlung, mit Anzahl und Zeitpunkt der letzten Buchung für die Begründung; die Kategorie auch je Position aus früheren
 * Positionen mit derselben Beschreibung (#3636). Ein stornierter Beleg war oft falsch
 * erfasst und zählt nicht.
 */

/** Wie der Lieferant eines Belegs erkannt wird: gewählter Kontakt, USt-IdNr. oder Name (ohne Groß- und Kleinschreibung) */
export interface Lieferant {
  supplierName: string;
  supplierUstId: string;
  supplierContactId: string | null;
}

/** Die Merkmale zu Werten, als Parameter zum Vergleich mit den Spalten der Belege */
export const eingabeZumVergleich = ({ supplierName, supplierUstId, supplierContactId }: Lieferant): LieferantZumVergleich =>
  lieferantZumVergleich({
    supplierName: sql`${supplierName}::text`,
    supplierUstId: sql`${supplierUstId}::text`,
    supplierContactId: sql`${supplierContactId}::uuid`,
  });

/** Gebuchte, nicht stornierte Belege desselben Lieferanten; null ohne jedes Merkmal */
function desselbenLieferanten(lieferant: Lieferant): SQL | null {
  if (!lieferant.supplierContactId && !lieferant.supplierUstId.trim() && !lieferant.supplierName.trim()) return null;
  return (
    and(
      eq(schema.documents.status, "gebucht"),
      documentNotCancelled(),
      lieferantGleich(lieferantZumVergleich(schema.documents), eingabeZumVergleich(lieferant)),
    ) ?? null
  );
}

/** Eine Kategorie mit Anzahl und letzter Buchung (ISO) für die Begründung */
export interface Kategorievorschlag {
  category: ExpenseCategory;
  count: number;
  total: number;
  last: string;
}

/** `unique`: Alle Belege des Lieferanten haben nur diese Kategorie, auch keiner daneben eine zweite; ein Privatanteil zählt nicht (#2832) */
export interface Lieferantenkategorie extends Kategorievorschlag {
  unique: boolean;
}

/**
 * Kategorie aus den gebuchten Belegen desselben Lieferanten: die häufigste, bei Gleichstand die zuletzt gebuchte, mit
 * Anzahl und letzter Buchung für die Begründung („7 von 9 Belegen als Software gebucht, zuletzt am …“). Ein aufgeteilter
 * Beleg zählt bei jeder seiner Kategorien, insgesamt aber einmal. Die Privatentnahme ist keine Kategorie eines Belegs
 * (BELEGKATEGORIEN, #1975) und wird nicht vorgeschlagen.
 */
export async function supplierCategory(lieferant: Lieferant): Promise<Lieferantenkategorie | null> {
  const filter = desselbenLieferanten(lieferant);
  if (!filter) return null;
  const rows = await db.execute<{ category: string; count: number; last: string; total: number }>(sql`
    with belege as (
      select ${schema.documents.id} as id, ${schema.documents.category} as category, ${schema.documents.lockedAt} as locked_at
        from ${schema.documents} where ${filter}
    ),
    kategorien as (
      select b.id, coalesce(s.category, b.category) as category, b.locked_at
        from belege b left join ${schema.documentSplits} s on s.document_id = b.id
    )
    select category, count(distinct id)::int as count, max(locked_at) as last,
           (select count(distinct id) from kategorien where category is not null)::int as total
      from kategorien where category is not null and category <> ${PRIVATENTNAHME} group by category`);
  const total = rows[0]?.total ?? 0;
  const top = mostFrequent(
    rows.map((r) => ({ value: r.category as ExpenseCategory, count: r.count, last: new Date(r.last).toISOString() })),
    total,
  );
  return top ? { category: top.value, count: top.count, total: top.total, last: top.last, unique: rows.length === 1 } : null;
}

/**
 * Kategorie je Beschreibung aus den gebuchten Positionen desselben Lieferanten (#3636, `gelerntePositionen`), nach
 * `positionsText`; nur für die gefragten Beschreibungen, und nur, wo es frühere Positionen gibt. Gezählt werden Positionen,
 * nicht Belege: Eine Monatsrechnung kann dieselbe Zeile mehrmals tragen.
 */
export async function positionsvorschlaege(lieferant: Lieferant, beschreibungen: readonly string[]): Promise<Record<string, Kategorievorschlag>> {
  const gefragt = new Set(beschreibungen.map(positionsText).filter(Boolean));
  const filter = gefragt.size > 0 ? desselbenLieferanten(lieferant) : null;
  if (!filter) return {};
  const rows = await db
    .select({
      description: schema.documentSplits.description,
      category: schema.documentSplits.category,
      count: sql<number>`count(*)::int`,
      last: sql<Date>`max(${schema.documents.lockedAt})`,
    })
    .from(schema.documentSplits)
    .innerJoin(schema.documents, eq(schema.documents.id, schema.documentSplits.documentId))
    .where(and(filter, isNotNull(schema.documentSplits.category), ne(schema.documentSplits.description, "")))
    .groupBy(schema.documentSplits.description, schema.documentSplits.category);
  const gelernt = gelerntePositionen(
    rows.map((r) => ({ description: r.description, value: r.category as ExpenseCategory, count: r.count, last: new Date(r.last).toISOString() })),
  );
  return Object.fromEntries([...gelernt].filter(([text]) => gefragt.has(text)).map(([text, { value, ...rest }]) => [text, { category: value, ...rest }]));
}

/** Bezahlung aus den gebuchten Belegen desselben Lieferanten, ab zwei Belegen mit Mehrheit (gelernteBezahlung) */
export async function supplierPayment(lieferant: Lieferant): Promise<{ payment: Zahlweg; count: number; total: number; last: string } | null> {
  const filter = desselbenLieferanten(lieferant);
  if (!filter) return null;
  const rows = await db
    .select({ payment: schema.documents.payment, count: sql<number>`count(*)::int`, last: sql<Date>`max(${schema.documents.lockedAt})` })
    .from(schema.documents)
    .where(filter)
    .groupBy(schema.documents.payment);
  const top = gelernteBezahlung(rows.map((r) => ({ value: r.payment, count: r.count, last: new Date(r.last).toISOString() })));
  return top ? { payment: top.value, count: top.count, total: top.total, last: top.last } : null;
}

/**
 * Kategorie und Bezahlung aus den gebuchten Belegen desselben Lieferanten (#295); gebucht wird erst auf Bestätigung. Der
 * Kategorie der Auslesung geht die gelernte nur vor, wenn sie eindeutig ist (#2832): Gehören die Belege eines Lieferanten
 * je nach Leistung in verschiedene Kategorien, kennt die Auslesung diesen Beleg, die häufigste nur die früheren. Keine
 * Ausgabe (eigene Ausgangsrechnung oder erhaltene Gutschrift, laut KI kein Beleg): kein Vorschlag. Der Privatanteil kommt
 * aus den Vorgaben der Firmendaten, z. B. Telefon 20 %.
 */
export async function vorschlaege(fields: ExtractedFields, categoryKnown: boolean, keineAusgabe: boolean, privateShares: Record<string, number>) {
  if (keineAusgabe) return { category: null, payment: null, privateShare: 0, positionen: {} };
  const lieferant = { supplierName: fields.supplierName, supplierUstId: fields.supplierUstId, supplierContactId: null };
  const gelernt = await supplierCategory(lieferant);
  const ausgelesen = categoryKnown ? fields.category : null;
  const category = gelernt && (gelernt.unique || !ausgelesen) ? gelernt.category : ausgelesen;
  const payment = (await supplierPayment(lieferant))?.payment ?? null;
  const positionen = await positionsvorschlaege(
    lieferant,
    (fields.positionen ?? []).map(({ description }) => description),
  );
  return { category, payment, privateShare: category ? (privateShares[category] ?? 0) : 0, positionen };
}

/**
 * Die Zeilen mit der Kategorie aus früheren Positionen (#3636) und deren Privatanteil; ohne Treffer gilt die Kategorie des
 * Belegs, ebenso, wo Haben nur mit einer Kategorie bucht (`nurEineKategorie`). Ein Anlagegut neben anderen Zeilen bleibt
 * vorgeschlagen: Das Buchen hält dann mit „erfasse sie als eigenen Beleg“ an, statt es still als Aufwand zu buchen.
 */
export function mitPositionsvorschlag<T extends { description: string; taxRate: BasisPoints; net: Cents }>(
  zeilen: readonly T[],
  vorschlaegeJeText: Record<string, Kategorievorschlag>,
  beleg: { currency: string; reverseCharge: string | null; abrechnung?: object | null },
  privateShares: Record<string, number>,
): (T & { kontierung?: { category: ExpenseCategory; privateShare: number } })[] {
  if (nurEineKategorie({ fremd: beleg.currency !== "EUR", reverseCharge: beleg.reverseCharge, abrechnung: Boolean(beleg.abrechnung) })) return [...zeilen];
  return zeilen.map((zeile) => {
    const category = vorschlaegeJeText[positionsText(zeile.description)]?.category;
    return category ? { ...zeile, kontierung: { category, privateShare: privateShares[category] ?? 0 } } : zeile;
  });
}
