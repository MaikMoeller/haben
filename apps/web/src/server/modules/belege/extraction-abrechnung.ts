import { distribute, taxIncluded, taxOf, type BasisPoints, type Cents } from "@haben/core";
import { z } from "zod";
import { gedreht, rundung, saetzeGegenlaeufig, type Differenz } from "./abrechnung-rundung.ts";
import { betraegeJeSatz, bruttosumme, nettosumme } from "./belegbetraege.ts";
import { decimalToCentsGerundet } from "./betrag-lesen.ts";

/*
 * Abrechnung über einen Zeitraum (#3005): Das Dokument nennt die Kosten („Ihr Anteil für den Abrechnungszeitraum“, „Ihre
 * Gesamtkosten“, „Abrechnungsbetrag“), daneben die geleisteten Vorauszahlungen oder Abschläge und daraus einen Saldo
 * („Ihr Guthaben“, „Ihre Nachzahlung“, „Restbetrag“).
 *
 * In Haben sind Vorauszahlungen und Abschläge schon beim Bezahlen Aufwand (#3012). Die Abrechnung trägt daher nur die
 * Differenz: ein Guthaben ist eine Gutschrift über den negativen Betrag („Erstattet bereits Bezahltes“), eine Nachzahlung
 * ein Beleg über den positiven. Die Kosten selbst stehen nicht als Betrag, sonst zählten die Abschläge doppelt.
 *
 * Gerechnet wird am Rechenweg des Belegs, nicht am Saldo allein: Aufwand minus Zahlungen, in der Größe, die der Beleg
 * druckt; die Richtung gibt der Rechenweg — ein Guthaben bucht negativ, eine Nachzahlung positiv. Der Haken
 * `istGutschrift` zählt dabei nicht: er heißt „Gutschrift zu unseren Gunsten“ und trifft damit auch ein Guthaben, das
 * Modell setzt ihn dort richtig und kippte bisher den Betrag. Ein Storno steht am gedruckten Minus der Zeilen; erst ein
 * zweites Minus am Saldo oder an allen Zahlungen macht ihn aus, das Minus an den Kosten allein bleibt beim Rechenweg —
 * solange eine zweite Zeile daneben steht. Steht keine daneben, ist das Minus der Kostenzeile die einzige Spur und der
 * Beleg bleibt ein Storno (#3062). Geht der gedruckte Saldo nicht auf, bleibt die Auslesung stehen und der Hinweis nennt
 * den Widerspruch — geraten wird nicht. Fehlt der Saldo, sagt der Hinweis, woher die Richtung kommt: vom Storno oder aus
 * dem Rechenweg.
 *
 * Die Positionen bleiben die Aufstellung der Kosten (#3005): Sie werden gegen die Kostensumme gehalten, der Betrag gegen
 * den Saldo, und gebucht wird die Differenz. Damit die Maske das nach dem Speichern noch kann, merkt sich der Beleg die
 * drei Zeilen und die Kostensumme (`AbrechnungMerker`, documents.abrechnung); nach dem Speichern ist die Auslesung weg.
 *
 * Die Betragszeilen des Modells sind nur die Aufteilung des Betrags, nicht der Betrag selbst (#3062). Nennt der Beleg
 * bei einer Abrechnung die Kosten, wo der Saldo gehört, ist die Summe der Zeilen der Aufwand statt der Differenz: Dann
 * bleibt der Betrag trotzdem der Rechenweg, und die Differenz wird im Verhältnis der Kosten auf deren Steuersätze
 * geteilt. Was das Modell als „Gesamt“ liest, entscheidet damit nichts — der Rechenweg entscheidet, die gelesene Zahl
 * dient nur der Gegenprobe.
 */

/** Die drei Zeilen einer Abrechnung, wie der Beleg sie druckt; `null` bei allen anderen Belegen */
export const abrechnungSchema = z
  .object({
    aufwand: z
      .string()
      .nullable()
      .describe(
        "Die Kosten des Abrechnungszeitraums, etwa „Ihr Anteil für den Abrechnungszeitraum“, „Ihre Gesamtkosten“ oder „Abrechnungsbetrag“, bei einem Storno mit dem gedruckten Minus, sonst null",
      ),
    zahlungen: z
      .array(z.string())
      .nullable()
      .describe("Die geleisteten Vorauszahlungen und Abschläge, je Zeile ein Betrag ohne Minus, bei einem Storno mit dem gedruckten Minus, sonst null"),
    saldo: z
      .string()
      .nullable()
      .describe(
        "Der Saldo aus Aufwand und Zahlungen, den der Beleg selbst nennt („Ihr Guthaben“, „Ihre Nachzahlung“, „Restbetrag“), ohne Minus, bei einem Storno mit dem gedruckten Minus, sonst null",
      ),
  })
  .nullable()
  .default(null)
  .describe(
    "Nur bei einer Abrechnung über einen Zeitraum (Jahres-, Betriebskosten-, Nebenkosten- oder Abschlagsabrechnung), auch ohne Vorauszahlungen, sonst null",
  );

export type Abrechnung = z.input<typeof abrechnungSchema>;

/** Eine Betragszeile, wie `amounts` sie führt */
export interface Betragszeile {
  taxRate: BasisPoints;
  net: Cents;
  tax: Cents;
}

/** Was die Auslesung als Betrag genommen hat; die Richtung des Belegkopfs zählt bei einer Abrechnung nicht (#3005) */
export interface Gelesen {
  amounts: readonly Betragszeile[];
  /** § 13b oder Erwerb: Der Beleg weist keine Steuer aus, seine Beträge sind netto (`alsBetraege`) */
  netto: boolean;
  /** Eine Betragszeile hat keinen lesbaren Satz und fehlt in `amounts` (#2805) */
  satzFehlt?: boolean;
}

/**
 * Was der Beleg sich als Abrechnung merkt (#3005, documents.abrechnung): die drei Zeilen, die Summe der Kostenpositionen
 * und der Betrag, den der Beleg trägt. Ohne diesen Merker wäre nach dem Speichern nicht mehr zu erkennen, dass die
 * Positionen die Kosten des Zeitraums sind statt der Buchungsgrundlage.
 */
export interface AbrechnungMerker {
  /** Kosten des Abrechnungszeitraums, ohne Vorzeichen wie der Beleg sie druckt */
  aufwand: Cents;
  /** Geleistete Vorauszahlungen und Abschläge, je Zeile, ohne Vorzeichen */
  zahlungen: Cents[];
  /**
   * Saldo laut Beleg mit dem Vorzeichen des Rechenwegs: ein Guthaben negativ, eine Nachzahlung positiv; null, wenn der
   * Beleg keinen nennt. Das Vorzeichen steht hier und nicht allein am Betrag, weil die Maske den Betrag mit dem
   * Eingabewert überschreibt (`documentInput`) — ein falsches Vorzeichen im Feld darf die Richtung des Belegs nach dem
   * Speichern und Neuladen nicht kippen (#3212).
   */
  saldo: Cents | null;
  /** Summe der Kostenpositionen (Netto und Steuer, bei § 13b und Erwerb nur Netto); ohne Aufstellung der Aufwand */
  kostensumme: Cents;
  /** Was der Beleg trägt: Aufwand minus Zahlungen, negativ als Guthaben oder Storno */
  betrag: Cents;
}

/** Der Betrag des Belegs, wie der Rechenweg ihn ergibt */
export interface Abrechnungsbetrag {
  amounts: Betragszeile[];
  /** Negativ ist eine Gutschrift („Erstattet bereits Bezahltes“), positiv ein Beleg */
  gross: Cents;
  /** Vorzeichen des Betrags; bei einer Abrechnung entscheidet der Rechenweg, nicht der Belegkopf */
  richtung: 1 | -1;
  /**
   * Die drei Zeilen für documents.abrechnung; `kostensumme` trägt hier den Aufwand (toFields setzt sie aus den Zeilen).
   * `null`, wenn die Differenz feststeht, sich aber nicht aufteilen lässt: Dann gibt es auch keine Beträge, und der Beleg
   * ist ein gewöhnlicher, in den der Nutzer sie je Satz einträgt.
   */
  merker: AbrechnungMerker | null;
}

/** Ein gedruckter Betrag ohne Richtung: Negatives egal, gefragt ist die Größe */
const groesse = (text: string | null | undefined): Cents | null => {
  const gelesen = text?.trim() ? decimalToCentsGerundet(text) : null;
  return gelesen === null ? null : Math.abs(gelesen.cents);
};

/**
 * Steht der Betrag mit Minus gedruckt? `groesse` wirft das Vorzeichen weg, weil der Rechenweg es nicht braucht; für den
 * Storno ist es die einzige Spur im Beleg: Eine stornierte Abrechnung druckt auch die Kosten mit Minus (#3005).
 */
export const mitMinusGedruckt = (text: string | null | undefined): boolean => {
  const gelesen = text?.trim() ? decimalToCentsGerundet(text) : null;
  return gelesen !== null && gelesen.cents < 0;
};

/** Der Betrag als Betragszeilen, dazu ob sie aus den Kosten des Zeitraums abgeleitet sind */
interface Aufteilung {
  amounts: Betragszeile[];
  /** Die Auslesung lieferte die Kosten statt des Saldos; die Differenz ist im Verhältnis der Kosten geteilt */
  ausKosten: boolean;
}

/**
 * Ergeben die Kosten schon die Differenz (keine Vorauszahlung, oder die Zeilen sind der Saldo je Satz), gibt es nichts zu
 * teilen: Jeder Satz behält sein Netto mit der Steuer darauf, auch einer im Minus. Den Rest trägt wie bei `distribute` der
 * größte Anteil, hier unter den Sätzen mit Steuer. Er mindert dessen Steuer, erhöht sie aber nur um das, was Haben selbst
 * gerundet haben kann; das Übrige zählt zum Netto: Es kann auch eine fehlende Kostenposition sein, und abziehbar ist nur die
 * geschuldete Steuer (§ 15 Abs. 1 Satz 1 Nr. 1 UStG). `null` heißt: Es bleibt mehr als eine Rundung.
 */
export function ohneTeilung(kosten: readonly Betragszeile[], differenz: Differenz): Betragszeile[] | null {
  const jeSatz = betraegeJeSatz(kosten).map(({ taxRate, net }) => ({ taxRate, net, tax: taxOf(net, taxRate) }));
  const summe = bruttosumme(jeSatz);
  const richtung = gedreht(kosten, summe, differenz) ? -1 : 1;
  const rest = differenz.betrag - richtung * summe;
  const { steuer, erlaubt } = rundung(kosten, differenz.zahlungen);
  if (Math.abs(rest) > erlaubt) return null;
  const mitSteuer = jeSatz.filter((a) => a.tax !== 0);
  const groesstes = Math.max(...mitSteuer.map((a) => Math.abs(a.net)));
  const traeger = mitSteuer.find((a) => Math.abs(a.net) === groesstes);
  if (rest !== 0 && !traeger) return null;
  // Höchstens um die Rundung hinauf, höchstens bis 0 hinunter; bei einem Storno für einen Satz im Minus spiegelbildlich
  const traegerSteuer = richtung * (traeger?.tax ?? 0);
  const spiegel = differenz.betrag < 0 && traegerSteuer < 0 ? -1 : 1;
  const restSteuer = spiegel * Math.max(Math.min(spiegel * rest, steuer), -Math.abs(traegerSteuer));
  return jeSatz.map((a) => {
    const [mehrNetto, mehrSteuer] = a === traeger ? [rest - restSteuer, restSteuer] : [0, 0];
    // `0 + x`: ein Satz ohne Betrag darf kein −0 werden
    return { taxRate: a.taxRate, net: 0 + richtung * a.net + mehrNetto, tax: 0 + richtung * a.tax + mehrSteuer };
  });
}

/**
 * Der Betrag mit den Betragszeilen des Belegs: Ein Beleg druckt den Saldo samt Steuersatz, Netto und Steuer stehen nicht
 * getrennt darauf. Bei einem Satz rechnet Haben Netto und Steuer aus dem Betrag. Bei mehreren Sätzen bleibt die Aufteilung
 * des Modells, nur die Richtung dreht auf den Rechenweg (#3005, eine Betriebskostenabrechnung trägt regelmäßig 19, 7 und
 * 0 %).
 *
 * Summieren sich die Zeilen dagegen auf den Aufwand, hat die Auslesung die **Kosten** des Zeitraums in die Betragszeilen
 * gelegt statt den Saldo. Der Betrag bleibt dann der Rechenweg (#3062), und die Differenz wird im Verhältnis der Kosten
 * auf deren Steuersätze geteilt: Die Steuer des Belegs gehört zu ihren Kosten, also geht die Vorsteuer im selben
 * Verhältnis zurück, und die Summe bleibt centgenau. Ohne Betragszeile, wenn ihre Summe weder Betrag noch Aufwand noch 0 ergibt
 * oder die Kosten eines Satzes im Minus und die eines anderen im Plus sind, bleibt die Auslesung stehen, statt eine
 * Aufteilung zu raten. Mit `netto` (§ 13b, Erwerb) weist der Beleg keine Steuer aus (§ 14a Abs. 5, § 14 Abs. 7 UStG): Aus der
 * Differenz ist keine herauszurechnen, die Zeilen kommen ohne sie zurück.
 */
function alsBetraege(zeilen: readonly Betragszeile[], differenz: Differenz, aufwand: Cents, netto: boolean): Aufteilung | null {
  const gross = differenz.betrag;
  const amounts = netto ? zeilen.map((a) => ({ ...a, tax: 0 })) : zeilen;
  const steuerIn = (betrag: Cents, taxRate: BasisPoints): Cents => (netto ? 0 : taxIncluded(betrag, taxRate));
  const [zeile, ...rest] = amounts;
  if (!zeile) return null;
  // Nullzeilen tragen kein Gewicht: ohne Anteil hat die Differenz keinen Verteilschlüssel, und `distribute` liefert lauter
  // Nullen — dann bleibt die Auslesung stehen, statt ein Vorzeichen zu raten (#3062). Die Regel gilt auch für eine einzige
  // Nullzeile: sonst rechnete die Ein-Satz-Zeile aus dem Betrag Netto und Steuer aus und erfände damit einen Satz, den der
  // Beleg nicht ausweist. Sie steht deshalb vor dem Zweig, der eine einzelne Zeile als den Betrag selbst nimmt.
  if (amounts.every((a) => a.net === 0 && a.tax === 0)) return null;
  if (rest.length === 0) {
    const tax = steuerIn(gross, zeile.taxRate);
    return { amounts: [{ taxRate: zeile.taxRate, net: gross - tax, tax: tax === 0 ? 0 : tax }], ausKosten: false };
  }
  const summe = bruttosumme(amounts);
  // Netto rundet nichts, da sagt schon das Vorzeichen allein, ob es ein Storno ist
  const dreht = netto ? Math.sign(summe) !== Math.sign(gross) : gedreht(amounts, summe, differenz);
  if (summe === gross || (dreht && summe === -gross)) {
    // `0 - x` statt `-x`: eine Nullzeile (0 % Miete) darf kein −0 werden
    return {
      amounts: betraegeJeSatz(
        amounts.map((a) => ({
          taxRate: a.taxRate,
          net: dreht ? 0 - a.net : a.net,
          tax: dreht ? 0 - a.tax : a.tax,
        })),
      ),
      ausKosten: false,
    };
  }
  const ergibt = (betrag: Cents) => Math.abs(summe) === Math.abs(betrag);
  // Heben sich die Sätze auf, ist die Summe 0 oder der Betrag mit dem anderen Vorzeichen; ohne Teilung geht auch das auf
  if (![aufwand, gross, 0].some(ergibt)) return null;
  // Netto rundet nichts: Ergäben die Kosten die Differenz, stünde sie schon oben
  const ungeteilt = netto ? null : ohneTeilung(amounts, differenz);
  if (ungeteilt) return { amounts: ungeteilt, ausKosten: false };
  if (!ergibt(aufwand) || saetzeGegenlaeufig(amounts)) return null;
  // Erst je Steuersatz mit Vorzeichen zusammenzählen, dann verteilen und die Steuer einmal je Satz rechnen: Eine
  // Minus-Position mindert das Entgelt ihres Satzes (§ 14 Abs. 4 Satz 1 Nr. 7 und 8 UStG), ohne Vorzeichen zöge sie
  // Differenz und Vorsteuer auf ihn. Abziehbar ist nur die Steuer auf die Restzahlung (UStAE 15.3 Abs. 5 Satz 1). Wie sie
  // auf die Sätze fällt, schreibt keine Quelle vor; das Verhältnis der Nettokosten ist eine Festlegung von Haben, weil der
  // Beleg die Abschläge meist nicht je Satz nennt (docs/adr/abrechnung-zeitraum.md). Rundete Haben je Kostenposition,
  // ergäben zehn Positionen zu 19 % bei 100,00 € Differenz 16,00 € Vorsteuer statt 15,97 € (#3080).
  // `document_amounts` trägt je Beleg und Satz genau eine Zeile (unique index document_amounts_rate); die Aufstellung
  // bleibt mit allen Positionen am Beleg stehen.
  const jeSatz = betraegeJeSatz(amounts);
  // `distribute` verteilt centgenau und legt den Rundungsrest auf den größten Anteil. Hebt sich ein Satz ganz auf, trägt
  // er nichts. Ohne Gewicht in irgendeinem Satz hätte die Differenz keinen Verteilschlüssel und `distribute` lieferte
  // lauter Nullen — dann bleibt die Auslesung stehen, statt eine Aufteilung von 0 zu behaupten (#3062). Ein einziger Satz
  // braucht keinen Schlüssel, er trägt die ganze Differenz
  const anteile = distribute(
    Math.abs(gross),
    jeSatz.map((a) => (jeSatz.length === 1 ? 1 : Math.abs(a.net))),
  );
  if (anteile.every((a) => a === 0)) return null;
  return {
    amounts: jeSatz.map(({ taxRate }, i) => {
      const anteil = anteile[i] ?? 0;
      // `0 - x` statt `-x`: ein Satz ohne Anteil darf kein −0 werden
      const brutto = gross < 0 ? 0 - anteil : anteil;
      const tax = steuerIn(brutto, taxRate);
      return { taxRate, net: brutto - tax, tax: tax === 0 ? 0 : tax };
    }),
    ausKosten: true,
  };
}

/** Woher das Minus kommt, das eine Abrechnung als Storno ausmacht */
type StornoSpur = "saldo" | "zahlungen" | "kostenzeile";

/**
 * Ist die Abrechnung als Storno gedruckt? Dann tragen die Kosten, die Zahlungen und der Saldo ein Minus, und der Beleg
 * kehrt die Richtung um. Ein Minus an der Kostenzeile allein reicht nicht, solange eine zweite Zeile daneben steht: Manche
 * Abrechnungen drucken den Anteil als Abzug und nennen daneben eine Nachzahlung. Erst ein zweites Minus macht den Storno
 * aus — der gedruckte Saldo, oder ohne Saldo alle Zahlungen. Steht gar keine zweite Zeile daneben, ist das Minus der
 * Kostenzeile die einzige Spur im Beleg; dann bleibt er ein Storno, und der Hinweis sagt, worauf er beruht (#3062).
 */
function stornoSpur(abrechnung: Abrechnung): StornoSpur | null {
  if (!mitMinusGedruckt(abrechnung?.aufwand)) return null;
  const saldo = abrechnung?.saldo;
  if (groesse(saldo) !== null) return mitMinusGedruckt(saldo) ? "saldo" : null;
  const zahlungen = abrechnung?.zahlungen ?? [];
  if (zahlungen.length === 0) return "kostenzeile";
  return zahlungen.every((z) => mitMinusGedruckt(z)) ? "zahlungen" : null;
}

/**
 * Der Rechenweg des Belegs, wie er gedruckt steht: Aufwand minus Zahlungen. `null`, wenn eine Zeile nicht lesbar ist —
 * dann wird nichts geraten.
 */
function rechenweg(abrechnung: Abrechnung): { aufwand: Cents; zahlungen: Cents[]; gezahlt: Cents; differenz: Cents } | null {
  const aufwand = groesse(abrechnung?.aufwand);
  if (aufwand === null) return null;
  const gelesen = (abrechnung?.zahlungen ?? []).map(groesse);
  if (gelesen.some((z) => z === null)) return null;
  const zahlungen = gelesen.map((z) => z ?? 0);
  const gezahlt = zahlungen.reduce<Cents>((summe, z) => summe + z, 0);
  return { aufwand, zahlungen, gezahlt, differenz: aufwand - gezahlt };
}

/**
 * Das Vorzeichen, das der Rechenweg des Belegs ergibt (#3005): Aufwand minus Zahlungen, bei einem Storno umgekehrt.
 * `null` heißt: keine Abrechnung, oder der Rechenweg geht auf null. Der Belegkopf braucht es, wenn sich die Betragszeilen
 * zu null summieren — dann trägt keine von ihnen eine Richtung, und das Kennzeichen „Gutschrift zu unseren Gunsten“ sagt
 * über den Saldo nichts (#3062).
 */
export function abrechnungsRichtung(abrechnung: Abrechnung): 1 | -1 | null {
  const weg = rechenweg(abrechnung);
  if (weg === null || weg.differenz === 0) return null;
  // Nennt der Beleg einen Saldo, muss der Rechenweg ihn ergeben; sonst hat `abrechnungLesen` ihn schon verworfen, und eine
  // Richtung aus einer verworfenen Rechnung wäre geraten (#3062). Dann entscheidet wie ohne Abrechnung der Belegkopf.
  const saldo = groesse(abrechnung?.saldo);
  if (saldo !== null && saldo !== Math.abs(weg.differenz)) return null;
  const gross = stornoSpur(abrechnung) !== null ? -weg.differenz : weg.differenz;
  return gross < 0 ? -1 : 1;
}

/**
 * Nimmt den Betrag aus dem Rechenweg des Belegs (#3005). `null` heißt: keine Abrechnung, oder der Rechenweg geht nicht auf
 * — dann bleibt die Auslesung stehen und ein Hinweis nennt den Grund.
 */
export function abrechnungLesen(abrechnung: Abrechnung, gelesen: Gelesen, betrag: (cents: Cents) => string, warnings: string[]): Abrechnungsbetrag | null {
  // Ohne die Kosten des Zeitraums ist es keine Abrechnung; der Saldo allein sagt nicht, was der Beleg trägt
  const weg = rechenweg(abrechnung);
  if (weg === null) {
    if (groesse(abrechnung?.aufwand) !== null) warnings.push("Abrechnung: eine Zahlung ist nicht lesbar — bitte den Betrag prüfen");
    return null;
  }
  const { aufwand, zahlungen, gezahlt, differenz } = weg;
  // Nennt der Beleg einen Saldo, muss der Rechenweg ihn ergeben; sonst gehört er nicht zu diesen Zeilen. Verglichen wird der
  // Betrag, nicht die Richtung: Aufwand und Zahlungen vertauscht ergeben dieselbe Größe, und das Wort im Beleg
  // („Ihr Guthaben“, „Ihre Nachzahlung“) liest die Auslesung nicht.
  const saldo = groesse(abrechnung?.saldo);
  if (saldo !== null && saldo !== Math.abs(differenz)) {
    warnings.push(
      `Abrechnung: ${betrag(aufwand)} Aufwand und ${betrag(gezahlt)} Zahlungen ergeben nicht den Saldo von ${betrag(saldo)} — bitte den Betrag prüfen`,
    );
    return null;
  }
  if (differenz === 0) {
    warnings.push(`Abrechnung: Aufwand und Zahlungen sind mit ${betrag(aufwand)} gleich — es bleibt kein Betrag zum Buchen`);
    return null;
  }
  // Ohne Saldo im Beleg prüft niemand die Richtung gegen eine gedruckte Zahl: sie kommt dann vom Storno oder aus dem
  // Rechenweg, und der Hinweis sagt, was gilt (#3062)
  const spur = stornoSpur(abrechnung);
  const storno = spur !== null;
  if (saldo === null && gezahlt > 0) {
    warnings.push(
      storno
        ? "Abrechnung: der Saldo fehlt — das Minus an den Zahlungen macht den Storno aus"
        : "Abrechnung: der Saldo fehlt — die Richtung kommt aus dem Rechenweg",
    );
  }
  // Ohne zweite Zeile trägt allein das Minus der Kostenzeile den Storno; der Hinweis nennt die Spur, statt sie zu verschweigen
  if (spur === "kostenzeile") {
    warnings.push("Abrechnung: ohne Saldo und ohne Zahlungen steht der Storno allein am Minus der Kostenzeile");
  }
  // Die Richtung gibt der Rechenweg, bei einem Storno die Umkehr. `istGutschrift` bleibt draußen: das Feld heißt
  // „Gutschrift oder Rechnungskorrektur zu unseren Gunsten“, und genau das ist ein Guthaben — mit dem Haken würde daraus
  // still ein Beleg (#3005).
  const gross = storno ? -differenz : differenz;
  // Fehlt ein Satz, fiele die ganze Differenz auf die Sätze, die lesbar sind (#2805)
  const aufteilung = gelesen.satzFehlt ? null : alsBetraege(gelesen.amounts, { betrag: gross, zahlungen }, aufwand, gelesen.netto);
  if (aufteilung === null) {
    // Sind die Betragszeilen die Kosten, dürfen sie nicht als Betrag stehen bleiben: Der Beleg bucht sonst die
    // Vorauszahlungen ein zweites Mal. Er trägt dann nur die Differenz als Gesamt, und Buchen hält an, bis die Beträge je
    // Satz eingetragen sind
    const kosten = saetzeGegenlaeufig(gelesen.amounts) && Math.abs(bruttosumme(gelesen.amounts)) === aufwand;
    const ohneBetraege = gelesen.satzFehlt || kosten;
    const ursache = gelesen.satzFehlt ? "ein Steuersatz fehlt" : "bei einem Satz sind die Kosten im Minus, bei einem anderen im Plus";
    const grund = ohneBetraege ? `${ursache}. Trag die Differenz je Steuersatz ein` : "bitte Netto und Steuer prüfen";
    warnings.push(`Abrechnung: die Differenz von ${betrag(Math.abs(gross))} lässt sich nicht auf die Steuersätze des Belegs aufteilen — ${grund}`);
    return ohneBetraege ? { amounts: [], gross, richtung: gross < 0 ? -1 : 1, merker: null } : null;
  }
  // Die Betragszeilen waren die Kosten, nicht der Saldo: Der Betrag bleibt der Rechenweg, und der Hinweis sagt, worauf die
  // Aufteilung sich bezieht — sonst stünde die Kostensumme als Betrag da, und die Maske meldete „zu viel verteilt" (#3062)
  if (aufteilung.ausKosten) {
    warnings.push(
      `Abrechnung: die Betragszeilen sind die Kosten von ${betrag(aufwand)}, nicht der Saldo — die Differenz von ${betrag(Math.abs(gross))} ist im Verhältnis der Kosten auf die Steuersätze verteilt`,
    );
  }
  // Ohne Zahlungen im Dokument ist nichts doppelt gebucht: dann bleibt es bei den Kosten, ohne Hinweis zur Differenz.
  // Der Hinweis ersetzt keinen Vorschlag — ob Haben den Differenzbeleg anbietet, ist offen (#3005)
  if (gezahlt > 0) {
    // Das Wort richtet sich am gebuchten Betrag aus, nicht an der Differenz: bei einem Storno kehrt die Richtung um, und
    // ein Guthaben neben einem positiven Beleg widerspräche dem Ergebnis (#3062)
    warnings.push(
      `Abrechnung: ${betrag(aufwand)} Aufwand und ${betrag(gezahlt)} Zahlungen ergeben ${storno ? "als Storno " : ""}${gross < 0 ? "ein Guthaben" : "eine Nachzahlung"} von ${betrag(Math.abs(differenz))} — der Beleg trägt nur die Differenz von ${betrag(gross)}. Die Vorauszahlungen bucht Haben bei der Zahlung; sind sie bei dir noch nicht gebucht, buche zuerst sie.`,
    );
  }
  // Der Saldo trägt das Vorzeichen des gebuchten Betrags, nicht das gedruckte: Ein Guthaben steht auf dem Beleg ohne
  // Minus, im Merker aber negativ, damit die Richtung das Speichern übersteht — die Maske schreibt `betrag` mit dem
  // Eingabewert um (#3212). Aufwand und Zahlungen bleiben ohne Vorzeichen wie gedruckt; den Storno trägt `betrag`.
  const saldoImMerker = saldo === null ? null : gross < 0 ? -saldo : saldo;
  // Nach dem Rechenweg oben ist keine Zahlung mehr null; `zahlungen` kommt fertig aus `weg`, damit die Einheit am Typ bleibt
  const merker: AbrechnungMerker = { aufwand, zahlungen, saldo: saldoImMerker, kostensumme: aufwand, betrag: gross };
  return { amounts: aufteilung.amounts, gross, richtung: gross < 0 ? -1 : 1, merker };
}

/**
 * Die Beträge je Steuersatz, die ein Abrechnungsbeleg bucht (#3005): die Differenz, im Verhältnis der Nettokostenpositionen
 * auf deren Sätze geteilt. Die Positionen selbst tragen die Aufstellung der Kosten und werden nicht gebucht; `null` heißt,
 * die Differenz lässt sich auf diese Sätze nicht aufteilen. Mit `netto` kommt die Steuer, die der Empfänger schuldet, auf die
 * Differenz (§ 13b Abs. 5, § 13a Abs. 1 Nr. 2, § 10 Abs. 1 UStG, UStAE 13b.13 Abs. 1).
 */
export function abrechnungBetraege(kosten: readonly Betragszeile[], merker: AbrechnungMerker, netto: boolean): Betragszeile[] | null {
  const aufwand = Math.abs(netto ? nettosumme(kosten) : bruttosumme(kosten));
  // Ohne Kostenzeile gibt es keinen Verteilschlüssel; `abrechnungAmounts` nimmt dann die Differenz aus den Betragszeilen
  const amounts = alsBetraege(kosten, merker, aufwand === 0 ? merker.aufwand : aufwand, netto)?.amounts ?? null;
  return netto && amounts ? amounts.map((a) => ({ ...a, tax: taxOf(a.net, a.taxRate) })) : amounts;
}
