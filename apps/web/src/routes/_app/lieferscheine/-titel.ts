import type { getDeliveryNoteDetail } from "../../../server/functions/delivery-notes.ts";

/** Überschrift und Titel des Tabs: mit Nummer, sobald sie vergeben ist */
export const deliveryNoteTitle = (data: Pick<Awaited<ReturnType<typeof getDeliveryNoteDetail>>, "number" | "replaces">) =>
  data.number ? `Lieferschein ${data.number}` : data.replaces ? "Lieferscheinkorrektur" : "Lieferscheinentwurf";
