import { useState } from "react";
import { Accordion } from "../../../components/Accordion.tsx";
import { DeliveryNotesCard } from "../../../components/DeliveryNotesCard.tsx";
import { InvoiceAttachments } from "../../../components/InvoiceAttachments.tsx";
import { useBereichAktiv } from "../../../lib/use-bereich.ts";
import type { Detail } from "./-rechnung-daten.ts";
import { type Ausbuchen, RestAusbuchen } from "./-rechnung-zahlungen.tsx";

/**
 * Was an einer festgeschriebenen Rechnung selten gebraucht wird, in einer Karte zum Aufklappen: Rest ausbuchen, Lieferscheine
 * und Anhänge. Gibt es Lieferscheine oder Anhänge, steht ihr Abschnitt offen.
 */
export function RechnungWeiteres({ data, inhaber, ausbuchen }: { data: Detail; inhaber: boolean; ausbuchen: Ausbuchen }) {
  const { invoice } = data;
  // Ausgeblendete Lieferscheine (Einstellungen › Bereiche) nehmen Abschnitt und Knopf mit; vorhandene bleiben sichtbar
  const lieferscheinBereich = useBereichAktiv("/lieferscheine");
  // Nur die eigene Wahl merken: Nach „Zurück“ kommen neue Lieferscheine erst nach dem ersten Zeichnen
  const [lieferscheineGewaehlt, setLieferscheineOffen] = useState<boolean | null>(null);
  const [anhaengeGewaehlt, setAnhaengeOffen] = useState<boolean | null>(null);
  const rest = inhaber && invoice.kind !== "storno" && data.ausbuchbar > 0;
  // Lieferscheine aus der Rechnung (#2995), nur für den Inhaber wie die Seiten der Lieferscheine
  const lieferscheine = inhaber && invoice.kind === "rechnung" && (lieferscheinBereich || data.deliveryNotes.length > 0);
  // Die Steuerberatung hängt nichts an
  const anhaenge = inhaber || data.attachments.length > 0;
  if (!rest && !lieferscheine && !anhaenge) return null;
  return (
    <Accordion>
      {rest && <RestAusbuchen invoiceId={invoice.id} open={data.ausbuchbar} gemindert={data.ausbuchbar < data.open} action={ausbuchen.formular} />}
      {lieferscheine && (
        <DeliveryNotesCard
          notes={data.deliveryNotes}
          quelle={{ invoiceId: invoice.id, art: invoice.documentType }}
          canCreate={lieferscheinBereich}
          aufklappen={{ offen: lieferscheineGewaehlt ?? data.deliveryNotes.length > 0, onOffen: setLieferscheineOffen }}
        />
      )}
      {anhaenge && (
        <InvoiceAttachments
          art={invoice.documentType}
          ownerId={invoice.id}
          attachments={data.attachments}
          editable={false}
          canAdd={inhaber}
          aufklappen={{ offen: anhaengeGewaehlt ?? data.attachments.length > 0, onOffen: setAnhaengeOffen }}
        />
      )}
    </Accordion>
  );
}
