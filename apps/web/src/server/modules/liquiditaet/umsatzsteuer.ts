import {
  ACCOUNTS,
  lastMonthOfPeriod,
  offeneUstZeitraeume,
  parsePeriodKey,
  periodKey,
  sondervorauszahlungsPosten,
  umsatzsteuerPosten,
  type Cents,
  type LiquiditaetsPosten,
  type UstZeitraum,
  kalenderjahrZeitraum,
  kalenderjahr,
} from "@haben/core";
import { sql } from "drizzle-orm";
import { db } from "../../db/index.ts";
import {
  abgegebeneZeitraeume,
  computedValues,
  ersterBuchungsmonat,
  ersterVoranmeldungszeitraum,
  loadDauerfrist,
  loadFrequencies,
} from "../umsatzsteuer/index.ts";
import type { Kontext } from "./kontext.ts";

/*
 * Umsatzsteuer der noch nicht abgegebenen Zeiträume (#1381): Kz 83, wie die Voranmeldung des Zeitraums heute
 * stünde (`computedValues`, auch für künftige Zeiträume), plus die Steuer der erwarteten Posten, die im Zeitraum entsteht (`umsatzsteuerPosten` im Kern).
 * Abgegebene Voranmeldungen kommen als offene Posten (offene-posten.ts). Kleinunternehmer geben keine ab.
 */

/**
 * Noch nicht abgegebene Zeiträume ab dem ersten Buchungsmonat oder einem früheren Beginn, spätestens ab dem laufenden.
 * Der Beginn der Fristen (`voranmeldungenAb`, #3662) nimmt nur überfällige davor heraus: Was noch fällig wird, geht vom
 * Konto ab, wer auch meldet.
 */
async function zeitraeume(k: Kontext): Promise<(UstZeitraum & { gebucht: Cents })[]> {
  const [frequencies, dauerfrist, abgegeben, buchungsmonat, erster] = await Promise.all([
    loadFrequencies(),
    loadDauerfrist(),
    abgegebeneZeitraeume(),
    ersterBuchungsmonat(k.heute),
    ersterVoranmeldungszeitraum(k.heute),
  ]);
  const beginn = periodKey(erster);
  const ab = parsePeriodKey([beginn, buchungsmonat, k.heute.slice(0, 7)].sort()[0]!)!;
  const liste = offeneUstZeitraeume({ ab, bis: k.bis, frequencies, dauerfrist, abgegeben, bundesland: k.bundesland }).filter(
    (z) => !k.kleinunternehmer(z.von) && (z.faellig >= k.heute || periodKey(lastMonthOfPeriod(z.zeitraum)) >= beginn),
  );
  const ergebnis: (UstZeitraum & { gebucht: Cents })[] = [];
  // Nacheinander: jede Rechnung liest das ganze Journal des Zeitraums
  for (const z of liste) {
    // Auch ein Zeitraum nach heute: Bei Sollversteuerung steht die Steuer einer Rechnung schon zum Ende der Leistung im
    // Journal bzw. im Plan der Anzahlungen (§ 13 Abs. 1 Nr. 1 Buchst. a UStG); im Dezember mit Abzug der Sondervorauszahlung
    ergebnis.push({ ...z, gebucht: (await computedValues(z.zeitraum)).kz83 });
  }
  return ergebnis;
}

/** Jahre, für die eine Sondervorauszahlung auf dem Konto „Umsatzsteuer-Vorauszahlungen 1/11“ gebucht ist */
async function sondervorauszahlungGezahlt(k: Kontext): Promise<Set<number>> {
  const konto = ACCOUNTS[k.kontenrahmen].sondervorauszahlung;
  // Kalenderjahr: Umsatzsteuer (SQL)
  const rows = await db.execute<{ jahr: number }>(sql`
    select distinct extract(year from e.date)::int as jahr from journal_lines l join journal_entries e on e.id = l.entry_id
    where l.account = ${konto} and l.debit > 0 and e.date >= ${kalenderjahrZeitraum(kalenderjahr(k.heute)).von}`);
  return new Set([...rows].map((r) => Number(r.jahr)));
}

/**
 * Geschätzte Umsatzsteuer je offenem Zeitraum aus den übrigen Posten der Vorschau und die Sondervorauszahlung. `posten`
 * sind alle anderen Posten; ihre Steuer (`steuer`) geht in den Zeitraum, in dem sie entsteht.
 */
export async function umsatzsteuerPostenLaden(k: Kontext, posten: readonly LiquiditaetsPosten[]): Promise<LiquiditaetsPosten[]> {
  const liste = await zeitraeume(k);
  const [frequencies, dauerfrist, gezahlt] = await Promise.all([loadFrequencies(), loadDauerfrist(), sondervorauszahlungGezahlt(k)]);
  const svz = k.kleinunternehmer(k.heute)
    ? []
    : sondervorauszahlungsPosten({
        heute: k.heute,
        bis: k.bis,
        frequencies,
        dauerfrist,
        gezahlt,
        bundesland: k.bundesland,
        bankdatenAb: k.bankdatenAb,
        foundedOn: k.foundedOn,
      });
  return [...umsatzsteuerPosten(liste, posten), ...svz];
}
