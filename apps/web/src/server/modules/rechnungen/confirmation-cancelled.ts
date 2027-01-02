import { inArray } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { DeliveryNoteError } from "./delivery-note-error.ts";

/** Storno einer Auftragsbestätigung (#4707) lesen; storniert wird in confirmation-cancellation.ts */

const cancellations = schema.orderConfirmationCancellations;

export interface ConfirmationCancellation {
  date: string;
  /** leer = keiner angegeben */
  reason: string;
}

/** Tag und Grund des Stornos je Auftragsbestätigung; ohne Storno fehlt sie */
export async function confirmationCancellations(q: Db | Tx, ids: string[]): Promise<Map<string, ConfirmationCancellation>> {
  if (ids.length === 0) return new Map();
  const rows = await q
    .select({ id: cancellations.orderConfirmationId, date: cancellations.date, reason: cancellations.reason })
    .from(cancellations)
    .where(inArray(cancellations.orderConfirmationId, ids));
  return new Map(rows.map(({ id, ...cancellation }) => [id, cancellation]));
}

/** Menge, die nach einem Storno noch gilt: nur das Gelieferte; ohne Storno die bestätigte */
export const effectiveQuantity = (confirmed: number, delivered: number, cancelled: boolean) => (cancelled ? Math.min(confirmed, delivered) : confirmed);

/** Nach dem Storno der Bestätigung entsteht kein Lieferschein mehr; eine Korrektur ändert nur einen bestehenden */
export function assertNotCancelled(number: string, cancelled: unknown) {
  if (cancelled) throw new DeliveryNoteError(`Auftragsbestätigung ${number} ist storniert; neue Lieferscheine dazu gibt es nicht mehr.`);
}
