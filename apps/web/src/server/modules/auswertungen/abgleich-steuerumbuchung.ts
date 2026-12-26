import { kalenderjahrZeitraum, type AdvanceVatChange } from "@haben/core";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { advanceVatPlans, gebuchteSteueranteile, hatVerrechnung, istNachgebucht } from "../rechnungen/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import type { VorgangZeile } from "./abgleich-vorgang.ts";

/*
 * Vorgang gegen Buchung für Rechnungen mit Verrechnung (#3820): je Steuersatz und Monat die Umsatzsteuer der gebuchten
 * Steuerumbuchungen (gebuchteSteueranteile) gegen die Änderungen, die der Anzahlungsplan (advanceVatPlans) heute rechnet und
 * die die Voranmeldung erläutert. Geschuldete Steuer ist positiv, wie in der Voranmeldung.
 * Was in einem gesperrten Jahr steht, berichtigt Haben im offenen (nochZuBuchen in advance-vat.ts). Die Steuer gehört aber ins
 * Jahr der Zahlung (§ 16 Abs. 1 UStG); deshalb bleibt dieses Jahr genannt, die Nachbuchung selbst nicht.
 */

/** Zeile einer Rechnung mit Verrechnung; `hinweis`, wenn ein späteres Jahr den Fehler ausgleicht */
export type VerrechnungsZeile = VorgangZeile & { hinweis?: string };

const SAETZE = [1900, 700] as const;

const jeMonat = (changes: readonly AdvanceVatChange[], satz: number) => {
  const monate = new Map<string, number>();
  for (const { date, shares } of changes)
    for (const share of shares) if (share.rate === satz) monate.set(date.slice(0, 7), (monate.get(date.slice(0, 7)) ?? 0) + share.tax);
  return monate;
};

export const nachgebuchtHinweis = (nummer: string | null, year: number) =>
  `Rechnung ${nummer ?? "ohne Nummer"}: Haben hat die Umsatzsteuer aus ${year} erst in einem späteren Jahr berichtigt, sie gehört aber ins Jahr ${year} (§ 16 Abs. 1 UStG). Kläre mit deiner Steuerberatung, ob die Umsatzsteuererklärung ${year} zu berichtigen ist. Wenn ja, darf der Betrag nicht zusätzlich in der neuen Voranmeldung bleiben.`;

const bisEnde = (monate: ReadonlyMap<string, number>, ende: string) => [...monate].reduce((summe, [monat, tax]) => (monat <= ende ? summe + tax : summe), 0);

export async function verrechneteSteuerumbuchungen(year: number, q: Db | Tx): Promise<VerrechnungsZeile[]> {
  const [verrechnung] = await q.select({ id: schema.invoiceSettlements.id }).from(schema.invoiceSettlements).limit(1);
  if (!verrechnung) return [];
  const zeitraum = kalenderjahrZeitraum(year);
  const [von, bis] = [zeitraum.von.slice(0, 7), zeitraum.bis.slice(0, 7)];
  const books = await loadCompany(q);
  const zeilen: VerrechnungsZeile[] = [];
  for (const { original, postingChanges } of await advanceVatPlans(q, year)) {
    if (!(await hatVerrechnung(original, q))) continue;
    const gebucht = await gebuchteSteueranteile(original, q);
    const nachgebucht = await istNachgebucht(q, books, original, { postingChanges: gebucht, balanceChanges: [] }, { postingChanges, balanceChanges: [] });
    const geplant = new Set(postingChanges.map(({ date }) => date.slice(0, 7)));
    for (const satz of SAETZE) {
      const journal = jeMonat(gebucht, satz);
      const vorgang = jeMonat(postingChanges, satz);
      // Am Ende des Jahres der Nachbuchung ist der Unterschied ausgeglichen
      if (nachgebucht && bisEnde(journal, bis) === bisEnde(vorgang, bis)) continue;
      const abweichend = [...new Set([...journal.keys(), ...vorgang.keys()])].sort().filter((monat) => (journal.get(monat) ?? 0) !== (vorgang.get(monat) ?? 0));
      for (const monat of abweichend) {
        if (monat < von || monat > bis || (nachgebucht && !geplant.has(monat))) continue;
        zeilen.push({
          zeitraum: monat,
          posten: `Rechnung ${original.number ?? "ohne Nummer"}: Umsatzsteuer ${satz / 100} % aus der Steuerumbuchung`,
          schluessel: `rechnung:${original.id}:ust:${monat}:${satz}`,
          journal: journal.get(monat) ?? 0,
          vorgang: vorgang.get(monat) ?? 0,
          ...(nachgebucht ? { hinweis: nachgebuchtHinweis(original.number, year) } : {}),
        });
      }
    }
  }
  return zeilen;
}
