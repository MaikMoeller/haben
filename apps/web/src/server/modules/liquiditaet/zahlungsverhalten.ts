import { addDays, erwarteterZahltag, MINDESTRECHNUNGEN_ZAHLUNGSVERHALTEN, zahlungsdauerKunde, type RechnungsDauer } from "@haben/core";
import { inArray } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { zahlungsdauern } from "../auswertungen/index.ts";
import { listInvoices } from "../rechnungen/index.ts";
import type { Kontext } from "./kontext.ts";

/*
 * Zahlungsverhalten je Kunde für die Vorschau (#2759): Median der Tage über Fälligkeit aus den Rechnungen, die der Kunde in den
 * letzten 12 Monaten ganz bezahlt hat, ab drei Rechnungen; sonst bleibt die Fälligkeit. Die Zahlungsdauer je Rechnung rechnet
 * `zahlungsdauern` wie „Auswertungen › Kunden“ (#1384). Rechnungen mit Lastschrift zahlen am Fälligkeitstag und behalten ihn.
 */

export interface Zahlungsverhalten {
  /** Tage über Fälligkeit je Kontakt; vorhanden nur mit genug Verlauf */
  mediane: Map<string, number>;
  /** Rechnungen, die per Lastschrift eingezogen werden */
  lastschrift: Set<string>;
}

const KEINES: Zahlungsverhalten = { mediane: new Map(), lastschrift: new Set() };

export async function ladeZahlungsverhalten(k: Kontext, rechnungIds: string[]): Promise<Zahlungsverhalten> {
  if (!k.zahlungsverhalten) return KEINES;
  const seit = addDays(k.heute, -365);
  const bezahlt = (await listInvoices(k.heute)).filter((i) => i.status === "final" && i.kind === "rechnung" && i.listStatus === "bezahlt" && i.contactId);
  const dauern = await zahlungsdauern(bezahlt);
  const jeKontakt = new Map<string, RechnungsDauer[]>();
  for (const i of bezahlt) {
    const dauer = dauern.get(i.id);
    if (dauer && dauer.bezahltAm >= seit) jeKontakt.set(i.contactId!, [...(jeKontakt.get(i.contactId!) ?? []), dauer]);
  }
  const mediane = new Map<string, number>();
  for (const [kontakt, liste] of jeKontakt) {
    if (liste.length >= MINDESTRECHNUNGEN_ZAHLUNGSVERHALTEN) mediane.set(kontakt, zahlungsdauerKunde(liste)!.medianUeberFaelligkeit);
  }
  const lastschrift = new Set(
    rechnungIds.length === 0
      ? []
      : (await db.select({ id: schema.invoices.id, art: schema.invoices.paymentMethod }).from(schema.invoices).where(inArray(schema.invoices.id, rechnungIds)))
          .filter((r) => r.art === "lastschrift")
          .map((r) => r.id),
  );
  return { mediane, lastschrift };
}

/** Erwarteter Tag samt Angabe für die Anzeige; null, wenn die Fälligkeit bleibt (kein Verlauf, Median 0) */
export function erwartung(
  k: Kontext,
  faellig: string,
  median: number | undefined,
): { datum: string; zahlungsverhalten: { faellig: string; tage: number } } | null {
  if (median === undefined || median === 0) return null;
  return { datum: erwarteterZahltag(faellig, median, k.heute, k.bundesland), zahlungsverhalten: { faellig, tage: median } };
}
