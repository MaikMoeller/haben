import { formatEuro, naechsteRate, type OffeneRate, summeOffen } from "@haben/core";
import { daysUntil, formatDayMonth, relativeDays } from "../lib/format.ts";
import type { InvoiceListStatus } from "../server/modules/rechnungen/index.ts";
import { Status, type StatusLook } from "./Status.tsx";

/** Was die Rechnungsliste je Rechnung liefert und der Status für seine Auskunft braucht */
export interface InvoiceStatusFacts {
  listStatus: InvoiceListStatus;
  dueDate: string;
  gross: number;
  paid: number;
  open: number;
  /** Letzte Zahlung oder Ausbuchung */
  settledOn?: string | null;
  /** Nummer des Stornos, das die Rechnung aufhebt */
  cancelledBy?: string | null;
  /** Übernahme aus dem Fremdsystem zurückgenommen (#3969); `listStatus` ist dann „storniert“ */
  withdrawn?: boolean;
  /** Nummer der Korrektur, die den Rest aufgehoben hat (#4612) */
  aufgehobenDurch?: string | null;
  /** Bei Storno und Korrektur: Nummer der Rechnung, die sie betreffen */
  correctsNumber?: string | null;
  /** Ratenzahlung (#4065): Stand jeder Rate; `dueDate` ist dann der Termin der ersten offenen */
  raten?: { stand: readonly OffeneRate[] } | null;
}

const LOOK: Record<InvoiceListStatus, StatusLook> = {
  entwurf: { text: "Entwurf", draft: true },
  offen: { text: "Offen" },
  teilbezahlt: { text: "Teilbezahlt", tone: "info" },
  bezahlt: { text: "Bezahlt", tone: "ok" },
  ausgebucht: { text: "Ausgebucht" },
  // Geld steht aus und die Frist ist vorbei: der eine Zustand der Liste, der herausspringen soll
  ueberfaellig: { text: "Überfällig", tone: "warn", emphasis: "urgent" },
  storniert: { text: "Storniert", tone: "danger" },
  aufgehoben: { text: "Aufgehoben", tone: "danger" },
  storno: { text: "Storno" },
  korrektur: { text: "Korrektur" },
};

/** Auskunft bei einer Ratenzahlung (#4065): welche Rate als Nächstes kommt oder was an Raten fehlt */
function ratenDetail(stand: readonly OffeneRate[]): string | null {
  const naechste = naechsteRate(stand);
  if (!naechste) return null;
  const tage = daysUntil(naechste.dueDate);
  const nummer = `Rate ${naechste.nr} von ${stand.length}`;
  if (tage >= 0) return `${nummer} fällig ${formatDayMonth(naechste.dueDate)}`;
  const fehlend = stand.filter((r) => r.open > 0 && daysUntil(r.dueDate) < 0);
  // Tage und Betrag zuerst: In der Liste am Handy ist nur dafür Platz
  return `${relativeDays(tage)}, ${formatEuro(summeOffen(fehlend))} · ${fehlend.length === 1 ? nummer : `${fehlend.length} von ${stand.length} Raten`}`;
}

/** Auskunft unter dem Status: was er für diese Rechnung gerade heißt */
export function invoiceStatusDetail(i: InvoiceStatusFacts): string | null {
  const raten = i.raten && ratenDetail(i.raten.stand);
  if (raten) return raten;
  switch (i.listStatus) {
    // Der leere Ring sagt schon, dass nichts festgeschrieben ist
    case "entwurf":
      return null;
    case "offen":
      return `fällig ${formatDayMonth(i.dueDate)}`;
    case "teilbezahlt":
      return `${formatEuro(i.paid)} von ${formatEuro(i.gross)}`;
    case "ueberfaellig": {
      const since = relativeDays(daysUntil(i.dueDate));
      return i.open === i.gross ? since : `${since}, ${formatEuro(i.open)} offen`;
    }
    case "bezahlt":
      return i.settledOn ? `am ${formatDayMonth(i.settledOn)}` : null;
    case "ausgebucht":
      return "als Forderungsausfall";
    case "storniert":
      return i.cancelledBy ? `durch ${i.cancelledBy}` : null;
    case "aufgehoben":
      return i.aufgehobenDurch ? `durch ${i.aufgehobenDurch}` : null;
    case "storno":
    case "korrektur":
      return i.correctsNumber ? `zu ${i.correctsNumber}` : null;
  }
}

export function InvoiceStatus({ invoice }: { invoice: InvoiceStatusFacts }) {
  // Es gibt keine Stornorechnung, deshalb ein eigenes Wort
  const { text, ...look } = invoice.withdrawn ? { ...LOOK.storniert, text: "Zurückgenommen" } : LOOK[invoice.listStatus];
  return (
    <Status {...look} detail={invoiceStatusDetail(invoice)}>
      {text}
    </Status>
  );
}
