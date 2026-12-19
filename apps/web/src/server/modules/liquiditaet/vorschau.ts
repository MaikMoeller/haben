import { liquiditaetsVorschau, type Cents, type Horizont, type Vorschau } from "@haben/core";
import { darlehenPosten } from "./darlehen.ts";
import { dauerbelegPosten } from "./dauerbelege.ts";
import { kontostaende, type Kontostaende } from "./konten.ts";
import { ladeKontext } from "./kontext.ts";
import { lohnPostenLaden, type LohnSchalter } from "./lohn.ts";
import { offenePostenPosten } from "./offene-posten.ts";
import { umsatzsteuerPostenLaden } from "./umsatzsteuer.ts";
import { vorauszahlungPosten } from "./vorauszahlungen.ts";
import { wiederkehrendPosten } from "./wiederkehrend.ts";

export type { LohnSchalter };

export interface LiquiditaetsBericht {
  vorschau: Vorschau;
  konten: Kontostaende;
  /** Aus den Firmendaten; null = keine Warnung */
  mindestbestand: Cents | null;
  /**
   * Was in der Vorschau fehlt, für den Hinweiskasten der Seite, etwa Einkommensteuer-Vorauszahlungen ohne zugeordnete
   * Zahlung, ein Darlehen ohne zugeordnete Rate oder der Lohn eines Teilmonats
   */
  hinweise: string[];
  /** Schalter „Lohn in der Liquiditätsvorschau“ für die Karte unten auf der Seite */
  lohn: LohnSchalter;
  /** Schalter „Zahlungsverhalten einrechnen“ für die Karte unten auf der Seite */
  zahlungsverhalten: boolean;
}

/**
 * Liquiditätsvorschau für die Seite Auswertungen › Liquidität (#1381): Kontostände plus offene Posten, künftige Dauerbelege
 * und wiederkehrende Rechnungen, Vorauszahlungen, Darlehensraten, Löhne mit Lohnsteuer und Beiträgen und die Umsatzsteuer
 * der noch nicht abgegebenen Zeiträume. Rechnet nur, bucht nichts. `ueberfaellige: false` lässt überfällige Forderungen weg.
 */
export async function liquiditaetsvorschau(
  heute: string,
  horizont: Horizont,
  { ueberfaellige = true }: { ueberfaellige?: boolean } = {},
): Promise<LiquiditaetsBericht> {
  const k = await ladeKontext(heute, horizont);
  // Nacheinander: jeder Adapter stellt mehrere Abfragen, gleichzeitig belegten sie den Pool
  const konten = await kontostaende(heute);
  const darlehen = await darlehenPosten(k);
  const lohn = await lohnPostenLaden(k);
  const vorauszahlungen = await vorauszahlungPosten(k);
  const posten = [
    ...(await offenePostenPosten(k, { ueberfaellige })),
    ...(await dauerbelegPosten(k)),
    ...(await wiederkehrendPosten(k)),
    ...vorauszahlungen.posten,
    ...darlehen.posten,
    ...lohn.posten,
  ];
  // Die Umsatzsteuer rechnet mit der Steuer der übrigen Posten
  const umsatzsteuer = await umsatzsteuerPostenLaden(k, posten);
  const vorschau = liquiditaetsVorschau({ heute, horizont, start: konten.bestand, posten: [...posten, ...umsatzsteuer] });
  return {
    vorschau,
    konten,
    mindestbestand: k.mindestbestand,
    hinweise: [...vorauszahlungen.hinweise, ...darlehen.hinweise, ...lohn.hinweise],
    lohn: lohn.schalter,
    zahlungsverhalten: k.zahlungsverhalten,
  };
}
