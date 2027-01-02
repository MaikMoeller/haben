import { recordedTaxShares, kalenderjahr, kaeuferAnzeige } from "@haben/core";
import { and, asc, eq, gte, isNull, lt, ne, or } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { invoiceNotWithdrawn } from "../../db/invoice-withdrawn.ts";
import { igMinderungVorLieferung, invoiceTotalsById, mixNachVerrechnungen } from "../rechnungen/index.ts";
import { ausbuchungsQuelle } from "./ausbuchung-quelle.ts";
import { AUCH_BEI_IST_NACH_RECHNUNG, rechnungsModus, type VatFiguresContext } from "./umsatz-quellen-kontext.ts";
import type { RevenueSource } from "./vat-figures.ts";

/**
 * Soll: Rechnungen im jeweiligen Meldezeitraum. Ist: nur Reverse Charge, Bauleistungen (§ 13b), innergemeinschaftliche
 * Lieferungen und Leistungen ins Drittland, die Meldung richtet sich nach der Rechnung, nicht nach der Zahlung (AUCH_BEI_IST_NACH_RECHNUNG).
 */
export async function rechnungsQuellen(q: Db | Tx, context: VatFiguresContext, start: string, end: string, advanceIds: Set<string>): Promise<RevenueSource[]> {
  const revenue: RevenueSource[] = [];
  const startYear = kalenderjahr(start);
  const startMonth = Number(start.slice(5, 7));
  const bauleistungStart = startMonth === 1 ? `${startYear - 1}-12-01` : `${startYear}-${String(startMonth - 1).padStart(2, "0")}-01`;
  const issued = await q
    .select()
    .from(schema.invoices)
    .where(
      and(
        eq(schema.invoices.status, "final"),
        or(
          and(gte(schema.invoices.igDeliveryReportDate, start), lt(schema.invoices.igDeliveryReportDate, end)),
          and(gte(schema.invoices.issueDate, start), lt(schema.invoices.issueDate, end)),
          and(gte(schema.invoices.serviceFrom, start), lt(schema.invoices.serviceFrom, end)),
          and(gte(schema.invoices.serviceTo, start), lt(schema.invoices.serviceTo, end)),
          // Bauleistungen (§ 13b Abs. 2 UStG): spätestens im Folgemonat nach Leistung gemeldet, auch bei späterer Rechnung
          and(
            eq(schema.invoices.taxTreatment, "bauleistung_13b"),
            or(
              and(gte(schema.invoices.serviceFrom, bauleistungStart), lt(schema.invoices.serviceFrom, start)),
              and(gte(schema.invoices.serviceTo, bauleistungStart), lt(schema.invoices.serviceTo, start)),
            ),
          ),
        ),
        invoiceNotWithdrawn(schema.invoices.id),
        // aus Lexoffice übernommen: die Steuer ist dort schon angemeldet
        isNull(schema.invoices.lexofficeVoucherId),
      ),
    )
    .orderBy(asc(schema.invoices.issueDate), asc(schema.invoices.number), asc(schema.invoices.id));
  const totals = await invoiceTotalsById(
    issued.map((i) => i.id),
    q,
  );
  await context.taxes.preload(issued.flatMap((i) => [i.id, i.correctsId]));
  for (const inv of issued) {
    if (advanceIds.has(inv.id)) continue;
    if (!(await context.taxes.invoicePostingAllowed(inv))) continue;
    const date = await context.taxes.date(inv);
    if (date < start || date >= end) continue;
    if ((await rechnungsModus(context, inv)) === "ist" && !AUCH_BEI_IST_NACH_RECHNUNG.some((t) => t === inv.taxTreatment)) continue;
    for (const t of totals.get(inv.id)?.taxes ?? []) {
      revenue.push({
        type: "invoice",
        date,
        invoiceId: inv.id,
        number: inv.number ?? "",
        customer: kaeuferAnzeige(inv.buyer),
        treatment: inv.taxTreatment,
        exemptionReason: inv.exemptionReason,
        rate: t.rate,
        base: t.base,
        tax: t.tax,
      });
    }
  }
  return revenue;
}

/**
 * Ausbuchungen (§ 17 UStG): Skonto und Forderungsausfall mindern die Bemessungsgrundlage im Monat der Ausbuchung.
 * Bei Ist zählt ohnehin nur, was bezahlt wird; ausgenommen, was auch bei Ist nach Rechnung zählt (AUCH_BEI_IST_NACH_RECHNUNG).
 */
export async function ausbuchungsQuellen(
  q: Db | Tx,
  context: VatFiguresContext,
  start: string,
  end: string,
  advanceIds: Set<string>,
): Promise<RevenueSource[]> {
  const revenue: RevenueSource[] = [];
  const rows = await q
    .select({
      date: schema.writeOffs.date,
      // Nicht „kind“: das hieße für rechnungsModus etwas anderes (TaxMetadata)
      writeOffKind: schema.writeOffs.kind,
      amount: schema.writeOffs.amount,
      taxShares: schema.writeOffs.taxShares,
      taxSharesInvoiceId: schema.writeOffs.taxSharesInvoiceId,
      invoiceId: schema.invoices.id,
      issueDate: schema.invoices.issueDate,
      igDeliveryReportDate: schema.invoices.igDeliveryReportDate,
      correctsId: schema.invoices.correctsId,
      advanceType: schema.invoices.advanceType,
      variant: schema.invoices.variant,
      serviceFrom: schema.invoices.serviceFrom,
      serviceTo: schema.invoices.serviceTo,
      number: schema.invoices.number,
      buyer: schema.invoices.buyer,
      treatment: schema.invoices.taxTreatment,
      exemptionReason: schema.invoices.exemptionReason,
    })
    .from(schema.writeOffs)
    .innerJoin(schema.invoices, eq(schema.invoices.id, schema.writeOffs.invoiceId))
    .where(
      and(
        or(gte(schema.writeOffs.date, start), and(gte(schema.invoices.igDeliveryReportDate, start), lt(schema.invoices.igDeliveryReportDate, end))),
        lt(schema.writeOffs.date, end),
        // Kursdifferenzen ändern die Bemessungsgrundlage nicht, sie bleibt beim Kurs der Rechnung
        ne(schema.writeOffs.kind, "kursdifferenz"),
      ),
    )
    .orderBy(asc(schema.writeOffs.date), asc(schema.writeOffs.id));
  const totals = await invoiceTotalsById([...new Set(rows.map((r) => r.invoiceId))], q);
  // Nach einer Verrechnung trägt die Ausbuchung nur noch die Sätze, die die Rechnung nach der Korrektur hat (#877, Befund 2).
  const mix = await mixNachVerrechnungen(totals, q);
  await context.taxes.preload(rows.map((r) => r.invoiceId));
  for (const r of rows) {
    if (advanceIds.has(r.invoiceId)) continue;
    const date = igMinderungVorLieferung(r, r.date) ?? r.date;
    if (date < start || date >= end) continue;
    if ((await rechnungsModus(context, r)) === "ist" && !AUCH_BEI_IST_NACH_RECHNUNG.some((t) => t === r.treatment)) continue;
    const stored = r.taxSharesInvoiceId === r.invoiceId ? r.taxShares?.map((t) => ({ rate: t.rate, base: -t.base, tax: -t.tax })) : null;
    const voll = totals.get(r.invoiceId)!;
    const shares = recordedTaxShares(voll, -r.amount, stored, mix.get(r.invoiceId) ?? [voll]);
    for (const share of shares) revenue.push(ausbuchungsQuelle({ ...r, date }, share));
  }
  return revenue;
}
