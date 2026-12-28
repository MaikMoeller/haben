import { planKostenartText } from "./bwa-plan-ansicht.ts";
import type { PlanQuellePosten } from "./bwa-plan-bekannt.ts";
import type { PlanKostenart } from "./bwa-plan.ts";
import { geltendeZeilen, type PlanZeile } from "./bwa-plan-zeilen.ts";
import { addDays, vorigerWerktag } from "./holidays.ts";
import { postenAus, type LiquiditaetsPosten } from "./liquiditaet.ts";
import { roundHalfAwayFromZero, type BasisPoints, type Cents } from "./money.ts";
import { MONTHS } from "./period.ts";
import { addMonthsAnchored } from "./recurring.ts";
import type { Bundesland } from "./steuernummer.ts";
import { taxRatesOn } from "./tax-rate.ts";

/*
 * Planwerte in der Liquiditätsvorschau (#3933): Was der Plan (#1611) je Kostenart und Monat über das hinaus schätzt, was die
 * übrigen Quellen der Vorschau und die Zahlungen des laufenden Monats schon bringen, steht als „geschätzt“ am letzten Werktag
 * des Monats. Der Planmonat gilt als Monat der Zahlung, auch in Bilanzjahren: Offenes aus dem Vormonat füllt dafür den Plan des
 * Monats, in dem es bezahlt wird.
 *
 * Damit nichts doppelt zählt, kommt nur Geschätztes in die Vorschau (bisherige Buchungen, von Hand). Was der Plan aus
 * Dauerbelegen, wiederkehrenden Rechnungen und Darlehen kennt, liefern deren eigene Posten. Dafür decken sie auch nur ihren
 * Vertrag und nicht das Geschätzte: Er kann in einem anderen Monat zahlen als geplant, privat oder gar nicht mehr.
 */

/**
 * Kostenarten, bei denen Geld fließt, mit Richtung und ob ohne Angabe der Regelsatz gilt. Es fehlen: Abschreibungen,
 * Eigenleistungen und sonstige Erlöse (Privatnutzung, Sachbezüge), weil kein Geld fließt oder es unklar ist, neutrale Posten
 * ebenso, und die Steuern vom Einkommen und Ertrag, deren Zahlungen die Vorschau selbst rechnet. Die verrechneten
 * kalkulatorischen Kosten gehen in `betragVon` von den sonstigen Kosten ab. Miete, Versicherungen, Zinsen und Lohn sind meist
 * steuerfrei oder nicht steuerbar (§ 4 Nr. 8, 10 und 12 UStG).
 */
const ZAHLUNGEN: Partial<Record<PlanKostenart, { richtung: "ein" | "aus"; regelsatz: boolean }>> = {
  erloese: { richtung: "ein", regelsatz: true },
  zinsertrag: { richtung: "ein", regelsatz: false },
  material: { richtung: "aus", regelsatz: true },
  fremdleistungen: { richtung: "aus", regelsatz: true },
  personal: { richtung: "aus", regelsatz: false },
  raum: { richtung: "aus", regelsatz: false },
  betrieblicheSteuern: { richtung: "aus", regelsatz: false },
  versicherungen: { richtung: "aus", regelsatz: false },
  kfz: { richtung: "aus", regelsatz: true },
  werbeReise: { richtung: "aus", regelsatz: true },
  warenabgabe: { richtung: "aus", regelsatz: true },
  instandhaltung: { richtung: "aus", regelsatz: true },
  sonstigeKosten: { richtung: "aus", regelsatz: true },
  zinsaufwand: { richtung: "aus", regelsatz: false },
};

/** Was am Tag für Umsatz- und Vorsteuer gilt */
export interface PlanSteuerregeln {
  kleinunternehmer: boolean;
  ohneVorsteuerabzug: boolean;
}

type SteuersatzZeile = Pick<PlanZeile, "kostenart" | "steuersatz">;

/**
 * Steuersatz eines Planwerts: der gewählte, sonst der Regelsatz des Monats oder 0 % nach der Kostenart. Ohne Vorsteuerabzug
 * stehen Kosten schon mit Steuer im Plan, und Erlöse sind ohne eigene Angabe steuerfrei; Kleinunternehmer haben keine Steuer.
 */
export function planSteuersatz(
  { kostenart, steuersatz }: SteuersatzZeile,
  monat: string,
  { kleinunternehmer, ohneVorsteuerabzug }: PlanSteuerregeln,
): BasisPoints {
  const zahlung = ZAHLUNGEN[kostenart];
  if (!zahlung || kleinunternehmer || (ohneVorsteuerabzug && zahlung.richtung === "aus")) return 0;
  if (steuersatz != null) return steuersatz;
  return zahlung.regelsatz && !ohneVorsteuerabzug ? taxRatesOn(monat).find((satz) => satz.kind === "standard")!.rate : 0;
}

/** Ob die Zeile geschätzt ist und nicht aus einem Vertrag stammt, den die Vorschau selbst kennt; Beendetes, das man übernommen hat, ist geschätzt */
const geschaetzt = ({ herkunft, basis }: PlanZeile): boolean => herkunft === "vorjahr" || herkunft === "hand" || basis !== null;

/** Ob ein Steuersatz an der Zeile etwas bewirkt, also sich wählen lässt */
export const planSteuersatzWaehlbar = (zeile: PlanZeile, { kleinunternehmer, ohneVorsteuerabzug }: PlanSteuerregeln): boolean => {
  const zahlung = ZAHLUNGEN[zeile.kostenart];
  return zahlung !== undefined && geschaetzt(zeile) && !kleinunternehmer && !(ohneVorsteuerabzug && zahlung.richtung === "aus");
};

/**
 * Verträge, die der Plan einzeln kennt, auch pausierte: In der Schätzung stecken sie nicht. Beendete, die man übernommen hat,
 * gehören zur Schätzung.
 */
function eigeneVertraege(zeilen: readonly PlanZeile[]): Set<string | null> {
  const vertraege = zeilen.filter(({ herkunft }) => herkunft !== "vorjahr" && herkunft !== "hand");
  const uebernommen = new Set(vertraege.flatMap((z) => (z.ausgenommen === null && geschaetzt(z) ? [z.herkunftId] : [])));
  return new Set(vertraege.flatMap((z) => (uebernommen.has(z.herkunftId) ? [] : [z.herkunftId])));
}

const summe = (betraege: readonly Cents[]) => betraege.reduce((s, b) => s + b, 0);

/** Der Betrag, soweit er zu `kostenart` zählt; verrechnete kalkulatorische Kosten mindern die sonstigen, in denen ihr Gegenstück steht */
function betragVon(kostenart: PlanKostenart, posten: { kostenart: PlanKostenart; betrag: Cents }): Cents {
  if (posten.kostenart === kostenart) return posten.betrag;
  return kostenart === "sonstigeKosten" && posten.kostenart === "kalkulatorisch" ? -posten.betrag : 0;
}

/** `wert`, begrenzt auf den Bereich zwischen 0 und `grenze`, die auch negativ sein darf */
const zwischenNullUnd = (grenze: Cents, wert: Cents): Cents => (grenze >= 0 ? Math.min(Math.max(wert, 0), grenze) : Math.max(Math.min(wert, 0), grenze));

/** Ein Betrag, der vom Plan abgeht, mit dem Dauerbeleg, der wiederkehrenden Rechnung oder dem Darlehen dahinter */
export interface PlanDeckung extends PlanQuellePosten {
  vertrag: string | null;
}

export interface PlanwerteEingabe {
  /** Wirtschaftsjahr des Plans, für die Quelle des Postens */
  jahr: number;
  zeilen: readonly PlanZeile[];
  /** Die Monate des Plans, je der Erste */
  monate: readonly string[];
  /** Was andere Quellen bringen und was im laufenden Monat schon gezahlt ist, ohne abziehbare Steuer; je Monat von `datum` */
  gedeckt: readonly PlanDeckung[];
  heute: string;
  bundesland: Bundesland | null;
  regeln: (datum: string) => PlanSteuerregeln;
}

/** Der Rest des Plans ab dem laufenden Monat, je Kostenart und Monat ein Posten mit seiner Steuer */
export function planwertePosten({ jahr, zeilen, monate, gedeckt, heute, bundesland, regeln }: PlanwerteEingabe): LiquiditaetsPosten[] {
  const vertraege = eigeneVertraege(zeilen);
  return monate.flatMap((monat, i) => {
    if (monat.slice(0, 7) < heute.slice(0, 7)) return [];
    const letzterTag = vorigerWerktag(addDays(addMonthsAnchored(monat, 1, 1), -1), bundesland);
    const datum = letzterTag < heute ? heute : letzterTag;
    const gelten = geltendeZeilen(zeilen, i);
    const imMonat = gedeckt.filter((g) => g.datum.slice(0, 7) === monat.slice(0, 7));
    return (Object.keys(ZAHLUNGEN) as PlanKostenart[]).flatMap((kostenart) => {
      const teile = gelten.map(({ zeile, betrag }) => ({ zeile, betrag: betragVon(kostenart, { kostenart: zeile.kostenart, betrag }) }));
      const schaetzung = teile.filter(({ zeile }) => geschaetzt(zeile));
      // Von Hand meint man den ganzen Betrag, auch die Verträge
      const vonHand = gelten.some(({ zeile }) => zeile.kostenart === kostenart && zeile.herkunft === "hand");
      const deckung = imMonat.filter((g) => vonHand || g.vertrag === null || !vertraege.has(g.vertrag));
      const geplant = summe(schaetzung.map((t) => t.betrag));
      const rest = zwischenNullUnd(geplant, geplant - summe(deckung.map((g) => betragVon(kostenart, g))));
      if (rest === 0) return [];
      // Verrechnete kalkulatorische Kosten kürzen Betrag und Steuer im selben Verhältnis
      const eigene = schaetzung.filter(({ zeile }) => zeile.kostenart === kostenart);
      const netto = summe(eigene.map((t) => t.betrag));
      const volleSteuer = summe(eigene.map(({ zeile, betrag }) => roundHalfAwayFromZero((betrag * planSteuersatz(zeile, monat, regeln(datum))) / 10_000)));
      const steuer = netto === 0 ? 0 : roundHalfAwayFromZero((rest * volleSteuer) / netto);
      const vorzeichen = ZAHLUNGEN[kostenart]!.richtung === "ein" ? 1 : -1;
      return postenAus(vorzeichen * (rest + steuer), {
        datum,
        text: `${planKostenartText(kostenart)}, Rest für ${MONTHS[Number(monat.slice(5, 7)) - 1]} ${monat.slice(0, 4)}`,
        quelle: { art: vorzeichen > 0 ? "planeinnahme" : "planausgabe", id: `${jahr}-${kostenart}` },
        sicherheit: "geschaetzt",
        // Ist wie Soll: Leistung bzw. Beleg und Zahlung liegen im selben Monat
        ...(steuer === 0 ? {} : { steuer: { betrag: vorzeichen * steuer, datum } }),
      });
    });
  });
}
