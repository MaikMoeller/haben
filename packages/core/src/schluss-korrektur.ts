import { abzugJeKostenstelle, erloesziel, gruppe, ohneErloeskonto, verteileErloesabzug, type InvoiceRevenuePosition } from "./invoice-revenue.ts";
import { roundHalfAwayFromZero, type BasisPoints, type Cents } from "./money.ts";

/*
 * Korrektur einer Schlussrechnung je Kostenstelle und eigenem Erlöskonto (#4140, #1281). Bei EÜR steht der Erlös einer Anzahlung ohne Kostenstelle, und die
 * Schlussrechnung bucht je Kostenstelle entsprechend weniger, als sie berechnet (#4020). Nähme eine Korrektur dort zurück, was sie
 * berechnet, bliebe ein Erlös unter null stehen. Sie nimmt darum je Kostenstelle nur den gebuchten Teil zurück und den Rest dort,
 * wo er steht.
 */

/** Erlöse der Schlussrechnung samt Abschlägen und früheren Korrekturen; beide Seiten ergeben je Satz dieselbe Summe */
export interface Schlussstand {
  /** Leistungen je Kostenstelle, nach Rabatt */
  berechnet: readonly InvoiceRevenuePosition[];
  /** Wo ihr Erlös gebucht ist, eine Anzahlung bei EÜR ohne Kostenstelle */
  gebucht: readonly InvoiceRevenuePosition[];
}

type Gruppe = Omit<InvoiceRevenuePosition, "net"> & { berechnet: Cents; gebucht: Cents; korrektur: Cents };

function gruppen({ berechnet, gebucht }: Schlussstand, korrektur: readonly InvoiceRevenuePosition[], satz: BasisPoints): Gruppe[] {
  const alle = new Map<string, Gruppe>();
  for (const [art, positionen] of Object.entries({ berechnet, gebucht, korrektur })) {
    for (const position of positionen) {
      if (position.taxRate !== satz) continue;
      const key = gruppe(position);
      const teil = alle.get(key) ?? { taxRate: satz, ...erloesziel(position), berechnet: 0, gebucht: 0, korrektur: 0 };
      teil[art as "berechnet" | "gebucht" | "korrektur"] += position.net;
      alle.set(key, teil);
    }
  }
  return [...alle.values()];
}

/** Der Teil der Minderung, der bei dieser Kostenstelle nicht gebucht ist; über das Berechnete hinaus gilt sie wie eingegeben */
function nichtGebucht({ berechnet, gebucht, korrektur }: Gruppe): Cents {
  if (berechnet <= 0 || korrektur >= 0) return 0;
  const minderung = Math.min(-korrektur, berechnet);
  return minderung - roundHalfAwayFromZero((minderung * Math.min(Math.max(gebucht, 0), berechnet)) / berechnet);
}

type Teil = Omit<InvoiceRevenuePosition, "net"> & { net: Cents; gebucht: Cents };

function jeGruppe(korrektur: readonly InvoiceRevenuePosition[], stand: Schlussstand, satz: BasisPoints): Teil[] {
  const teile = gruppen(stand, korrektur, satz);
  const fehlt = teile.map(nichtGebucht);
  const woanders = verteileErloesabzug(
    fehlt.reduce((summe, betrag) => summe + betrag, 0),
    teile.map(({ berechnet, gebucht }) => Math.max(gebucht - berechnet, 0)),
  );
  return teile.map(({ berechnet: _, korrektur: eingegeben, ...position }, i) => ({ ...position, net: eingegeben + fehlt[i]! - woanders[i]! }));
}

/**
 * Die Positionen der Korrektur, wie sie zu buchen sind. Was bei einer Kostenstelle nicht gebucht ist, geht dort ab, wo mehr
 * gebucht als berechnet ist: bei einer Anzahlung ohne Kostenstelle. Eigene Erlöskonten ändern nichts daran, wie viel je
 * Kostenstelle abgeht (abzugJeKostenstelle).
 */
export function korrekturNachStand(korrektur: readonly InvoiceRevenuePosition[], stand: Schlussstand): InvoiceRevenuePosition[] {
  const ohneKonten = { berechnet: stand.berechnet.map(ohneErloeskonto), gebucht: stand.gebucht.map(ohneErloeskonto) };
  return [...new Set(korrektur.map(({ taxRate }) => taxRate))].flatMap((satz) => {
    const teile = jeGruppe(korrektur, stand, satz);
    const abzuege = abzugJeKostenstelle(
      teile.map(({ net, gebucht, ...ziel }) => ({ ziel, abzug: -net, frei: gebucht })),
      jeGruppe(korrektur.map(ohneErloeskonto), ohneKonten, satz).map(({ net, ...ziel }) => ({ ...ziel, abzug: -net })),
    );
    return teile.flatMap(({ net: _, gebucht: _g, ...position }, i) => (abzuege[i] === 0 ? [] : [{ ...position, net: -abzuege[i]! }]));
  });
}
