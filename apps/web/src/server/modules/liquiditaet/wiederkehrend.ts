import { computeInvoiceTotals, invoiceRecurrenceDueDate, invoiceRecurrenceSchedule, leistungsdatum, type LiquiditaetsPosten } from "@haben/core";
import { listRecurring } from "../rechnungen/index.ts";
import type { Kontext } from "./kontext.ts";
import { erwartung, ladeZahlungsverhalten } from "./zahlungsverhalten.ts";

/*
 * Künftige wiederkehrende Rechnungen: aktive Vorlagen, je Termin ab `nextDate` bis zum Ende des Horizonts der Bruttobetrag
 * zur Fälligkeit bzw. zum erwarteten Zahltag des Kunden (#2759) (Rechnungsdatum plus Zahlungsziel, `invoiceDueDate`), erwartet. Die Summen rechnet `computeInvoiceTotals`
 * wie bei der Rechnung, die der Lauf daraus anlegt. Die Umsatzsteuer entsteht bei Istversteuerung mit dem Zahlungseingang
 * (§ 13 Abs. 1 Nr. 1 Buchst. b UStG), bei Sollversteuerung mit Ablauf des Monats, in dem die Leistung ausgeführt ist
 * (Buchst. a Satz 1): am letzten Tag des Leistungszeitraums, wie der Lauf ihn setzt (`invoiceForDate`, `invoice-finalize.ts`).
 */

const HOECHSTENS_TERMINE = 60;

export async function wiederkehrendPosten(k: Kontext): Promise<LiquiditaetsPosten[]> {
  const posten: LiquiditaetsPosten[] = [];
  const verhalten = await ladeZahlungsverhalten(k, []);
  for (const { recurring: vorlage, contactName } of await listRecurring()) {
    if (!vorlage.active) continue;
    const { tax, gross } = computeInvoiceTotals(vorlage.lines, vorlage.priceMode);
    if (gross === 0) continue;
    let termin: string | null = vorlage.nextDate;
    for (let i = 0; i < HOECHSTENS_TERMINE && termin !== null && termin <= k.bis && (!vorlage.endDate || termin <= vorlage.endDate); i++) {
      const schedule = invoiceRecurrenceSchedule(termin, vorlage.recurrence, vorlage.servicePeriod, vorlage.anchorDay);
      if (!schedule) break;
      const faellig = invoiceRecurrenceDueDate(termin, vorlage.paymentTermDays, k.bundesland);
      if (!faellig) break;
      // Mit Lastschrift zahlt der Kunde am Fälligkeitstag; sonst gilt sein Zahlungsverhalten (#2759)
      const erwartet = gross > 0 && vorlage.paymentMethod !== "lastschrift" ? erwartung(k, faellig, verhalten.mediane.get(vorlage.contactId)) : null;
      const datum = erwartet?.datum ?? faellig;
      const { period: zeitraum, nextDate } = schedule;
      const steuerAm =
        k.versteuerung(termin) === "ist" ? datum : leistungsdatum({ belegdatum: termin, leistungVon: zeitraum?.from, leistungBis: zeitraum?.to });
      posten.push({
        datum,
        betrag: Math.abs(gross),
        richtung: gross > 0 ? "ein" : "aus",
        text: [vorlage.name, contactName].filter(Boolean).join(" · "),
        quelle: { art: "wiederkehrend", id: vorlage.id },
        sicherheit: "erwartet",
        ...(erwartet ? { zahlungsverhalten: erwartet.zahlungsverhalten } : {}),
        ...(tax !== 0 && !k.kleinunternehmer(termin) ? { steuer: { betrag: tax, datum: steuerAm } } : {}),
      });
      termin = nextDate;
    }
  }
  return posten;
}
