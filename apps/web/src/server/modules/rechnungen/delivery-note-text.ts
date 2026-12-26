import { type Language, texts } from "@haben/dokumente";
import type { Db, Tx } from "../../db/index.ts";
import { deliveryNoteRefs } from "./delivery-note-billed.ts";
import { withDetail } from "./delivery-notes.ts";

/**
 * Positionen für Blatt und E-Rechnung mit ihrem Lieferschein in der Beschreibung (BT-154, #3546), gespeichert bleibt der
 * eigene Text. Die Lieferscheinnummer auf Belegebene (BT-16) gibt es in EN 16931 höchstens einmal (XRechnung 3.0.2, 11.1;
 * UBL-SR-03), eine Sammelrechnung nennt sie deshalb hier. Das kodierte Feld je Position wäre BT-128 mit der Kennung DQ
 * (UNTDID 1153, „Delivery note number“).
 * ponytail: BT-128 kennt @speicherstadt/einvoice noch nicht; gibt es das Feld, kommt die Nummer zusätzlich dorthin.
 */
export async function withDeliveryNoteText<L extends { detail: string; deliveryNoteId?: string | null | undefined }>(
  q: Db | Tx,
  lines: L[],
  language: Language,
): Promise<L[]> {
  const refs = await deliveryNoteRefs(q, lines);
  if (refs.size === 0) return lines;
  const t = texts(language);
  return lines.map((line) => {
    const ref = line.deliveryNoteId ? refs.get(line.deliveryNoteId) : undefined;
    return ref ? { ...line, detail: withDetail(line.detail, t.lineDeliveryNote(ref.number, t.date(ref.deliveryDate))) } : line;
  });
}
