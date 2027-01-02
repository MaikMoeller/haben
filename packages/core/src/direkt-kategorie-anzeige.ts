import { type direktKategorienFuer, ertragskonto, kategorieArt, type KategorieAngabe, kategorieText } from "./direkt-kategorie.ts";
import { type Kontenrahmen, kategorieMitKonto } from "./kontenplan.ts";

/* Kategorien der Direktbuchung mit Kontonummer, nur für die Oberfläche */

/** Wie `kategorieText`, nur für die Oberfläche: Ausgaben mit der Nummer des Kontos („Telefon (6805)“, #1438); der Buchungstext bleibt bei `kategorieText` */
export function kategorieAnzeige(angabe: KategorieAngabe, kontenrahmen: Kontenrahmen): string {
  // Ein eigenes Konto steht nicht im Kontenplan: Nummer und Name kommen aus der aufgelösten Angabe (#270)
  if (angabe.ownAccount) return `${angabe.ownAccount.name} (${angabe.ownAccount.account})`;
  return kategorieArt(angabe.kategorie) === "einnahme" ? kategorieText(angabe) : kategorieMitKonto(kontenrahmen, angabe.kategorie);
}

/**
 * Die Kategorien der Auswahl „Direkt buchen“ mit der Nummer ihres Kontos (#1438, #4566). Die Erlöse bleiben ohne: Ihr Konto hängt
 * am Steuersatz und steht dort.
 */
export function kategorienMitKonto(kategorien: ReturnType<typeof direktKategorienFuer>, kontenrahmen: Kontenrahmen): ReturnType<typeof direktKategorienFuer> {
  return kategorien.map((k) => {
    if (k.art === "ausgabe") return { ...k, label: kategorieMitKonto(kontenrahmen, k.value) };
    return k.value === "erloese" ? k : { ...k, label: `${k.label} (${ertragskonto({ kategorie: k.value, steuersatz: 0 }, kontenrahmen)})` };
  });
}
