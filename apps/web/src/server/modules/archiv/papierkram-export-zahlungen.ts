import type { PapierkramExportPaymentRow, PapierkramExportVoucher } from "@haben/import";
import { and, eq, inArray } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema, type Tx } from "../../db/index.ts";
import type { LegacyKnownPayment } from "./legacy-store.ts";

const SOURCE = "papierkram-export" as const;
const ORPHAN_PAYMENT_WARNING = /Zahlungszeile\(n\) ohne passenden Beleg oder Rechnung/;

function orphanPayments(paymentRows: PapierkramExportPaymentRow[], vouchersInZip: PapierkramExportVoucher[]): PapierkramExportPaymentRow[] {
  const invoiceInZip = new Set(vouchersInZip.filter((v) => v.kind === "invoice").map((v) => v.voucher.number));
  const expenseInZip = new Set(vouchersInZip.filter((v) => v.kind === "expense").map((v) => v.voucher.number));
  return paymentRows.filter((row) => {
    if (row.invoiceNumber) return !invoiceInZip.has(row.invoiceNumber);
    if (row.expenseNumber) return !expenseInZip.has(row.expenseNumber);
    return true;
  });
}

function lexofficeIdOf(row: PapierkramExportPaymentRow): string | null {
  if (row.invoiceNumber) return `${SOURCE}/invoice/${row.invoiceNumber}`;
  if (row.expenseNumber) return `${SOURCE}/expense/${row.expenseNumber}`;
  return null;
}

function groupByLexofficeId(orphans: PapierkramExportPaymentRow[]): {
  byLexofficeId: Map<string, PapierkramExportPaymentRow[]>;
  withoutTarget: number;
} {
  const withId = orphans.flatMap((row) => {
    const lexofficeId = lexofficeIdOf(row);
    return lexofficeId ? [{ lexofficeId, row }] : [];
  });
  const byLexofficeId = withId.reduce((map, entry) => {
    const list = map.get(entry.lexofficeId) ?? [];
    list.push(entry.row);
    map.set(entry.lexofficeId, list);
    return map;
  }, new Map<string, PapierkramExportPaymentRow[]>());
  return { byLexofficeId, withoutTarget: orphans.length - withId.length };
}

/**
 * Zahlungszeilen zu Belegen, die in diesem ZIP fehlen, aber schon aus einem früheren Jahres-ZIP archiviert sind
 * (#3019). Die Archivkopie bleibt unverändert; die Zeilen landen nur in legacy_voucher_payments.
 */
export async function importCrossYearPayments(
  actor: string,
  importId: string,
  paymentRows: PapierkramExportPaymentRow[],
  vouchersInZip: PapierkramExportVoucher[],
): Promise<{ attached: number; unmatched: number }> {
  const orphans = orphanPayments(paymentRows, vouchersInZip);
  if (orphans.length === 0) return { attached: 0, unmatched: 0 };
  const { byLexofficeId, withoutTarget } = groupByLexofficeId(orphans);
  if (byLexofficeId.size === 0) return { attached: 0, unmatched: withoutTarget };

  return withActor(actor, async (tx) => {
    const existing = await tx
      .select({ id: schema.lexofficeVouchers.id, lexofficeId: schema.lexofficeVouchers.lexofficeId })
      .from(schema.lexofficeVouchers)
      .where(and(eq(schema.lexofficeVouchers.source, SOURCE), inArray(schema.lexofficeVouchers.lexofficeId, [...byLexofficeId.keys()])));
    const idByLex = new Map(existing.map((row) => [row.lexofficeId, row.id]));
    // let: Zähler über sequentielle Inserts je Beleg (eine Transaktion)
    let attached = 0;
    // let: Zähler über sequentielle Inserts je Beleg (eine Transaktion)
    let unmatched = withoutTarget;
    for (const [lexofficeId, rows] of byLexofficeId) {
      const voucherId = idByLex.get(lexofficeId);
      if (!voucherId) {
        unmatched += rows.length;
        continue;
      }
      await insertPapierkramPayments(
        tx,
        voucherId,
        importId,
        rows.map((row, index) => ({
          externalId: `${lexofficeId}/payment/${row.date}/${row.amount}/${index}`,
          date: row.date,
          amount: row.amount,
          accountName: null,
          evidence: { source: SOURCE, type: "payment", booking: row.booking },
        })),
      );
      attached += rows.length;
    }
    return { attached, unmatched };
  });
}

export async function insertPapierkramPayments(tx: Tx, voucherId: string, importId: string, payments: LegacyKnownPayment[]) {
  for (const payment of payments) {
    await tx
      .insert(schema.legacyVoucherPayments)
      .values({
        voucherId,
        importId,
        source: SOURCE,
        externalId: payment.externalId,
        date: payment.date,
        amount: payment.amount,
        accountName: payment.accountName,
        raw: payment.evidence,
      })
      .onConflictDoNothing({ target: [schema.legacyVoucherPayments.source, schema.legacyVoucherPayments.externalId] });
  }
}

export function orphanWarningCount(warnings: string[]): number {
  const match = warnings.find((w) => ORPHAN_PAYMENT_WARNING.test(w))?.match(/^(\d+)/);
  return match ? Number(match[1]) : 0;
}

export function warningsAfterCrossYear(warnings: string[], unmatched: number): string[] {
  const without = warnings.filter((w) => !ORPHAN_PAYMENT_WARNING.test(w));
  if (unmatched <= 0) return without;
  return [...without, `${unmatched} Zahlungszeile(n) ohne passenden Beleg oder Rechnung.`];
}
