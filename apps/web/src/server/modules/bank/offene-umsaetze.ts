import { ownAccounts } from "./accounts.ts";
import { openItems } from "./offene-posten.ts";
import { listTransactions } from "./transaction-list.ts";
import { mitHinweisen } from "./umsatzauswahl.ts";

/**
 * Offene Umsätze mehrerer Konten, je Konto dieselbe Seite, für KI-Assistenten (#3886). Status und Vorschlag kommen aus
 * `mitHinweisen` wie in der Umsatzliste, in einem Aufruf für alle Konten, damit ein offener Posten nur bei einem Umsatz steht.
 */
export async function offeneUmsaetze(konten: Parameters<typeof mitHinweisen>[3], { limit, offset }: { limit: number; offset: number }) {
  const [items, own, seiten] = await Promise.all([
    openItems(),
    ownAccounts(),
    Promise.all(konten.map(async (konto) => (await listTransactions(konto.id, "offen", "", undefined, offset)).slice(0, limit))),
  ]);
  return mitHinweisen(seiten.flat(), items, own, konten);
}
