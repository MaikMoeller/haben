import {
  abziehbarerAnteil,
  abziehbareSteuer,
  dauerbelegFaellig,
  dauerbelegPositionen,
  dauerbelegSummen,
  folgeTermin,
  PRIVATENTNAHME,
  type BasisPoints,
  type Cents,
  type DauerbelegBetrag,
  type LiquiditaetsPosten,
  VOLLER_ABZUG,
} from "@haben/core";
import { listDauerbelege } from "../belege/index.ts";
import type { Kontext } from "./kontext.ts";

/*
 * Künftige Dauerbelege: aktive Vorlagen mit Zahlung „Bank“, je Termin bis zum Ende des Horizonts der Bruttobetrag zur
 * Fälligkeit (Termin plus Zahlungsziel), erwartet. Pausierte und beendete Vorlagen und solche mit Zahlung „privat“ oder
 * „Kasse“ fehlen. Ab `nextDate`: frühere Termine hat der Lauf schon als Beleg angelegt, gebucht stehen sie unter den
 * offenen Verbindlichkeiten.
 */

/**
 * Die Vorsteuer, die die Buchung des Belegs abziehen wird. Ein Beleg aus dem Lauf hat keinen eigenen Anteil, es gilt
 * `anteil` aus den Firmendaten (abziehbarerAnteil) am Termin.
 * - Zollbescheid: der ganze Betrag ist Vorsteuer (Kz 62), buchbar nur mit vollem Abzug und ohne Privatanteil
 *   (einfuhrumsatzsteuerPosting); einen Steuerausweis hat ein Bescheid nicht.
 * - Sonst nur mit ausgewiesener Steuer (§ 15 Abs. 1 Satz 1 Nr. 1 UStG) oder aus einer Kleinbetragsrechnung: die Steuer
 *   der betrieblichen Positionen (ohne Entnahmen), davon der abziehbare Anteil.
 */
function erwarteteVorsteuer(vorlage: { amounts: DauerbelegBetrag[]; taxShown: boolean; kleinbetrag: boolean }, anteil: BasisPoints): Cents {
  // Die betriebliche Steuer steht in den Positionen der Vorlage, der Privatanteil als Entnahme daneben (#1975)
  const positionen = dauerbelegPositionen(vorlage);
  const entnahme = positionen.some((p) => p.category === PRIVATENTNAHME);
  // Nur ein reiner Bescheid: Gemischt mit anderen Kategorien lässt sich der Beleg nicht buchen (buchungsreife), und die
  // Miete daneben wäre keine Vorsteuer
  const betrieblich = positionen.filter((p) => p.category !== PRIVATENTNAHME);
  if (betrieblich.length > 0 && betrieblich.every((p) => p.category === "einfuhrumsatzsteuer")) {
    return anteil === VOLLER_ABZUG && !entnahme ? dauerbelegSummen(vorlage.amounts).gross : 0;
  }
  // Eine Kleinbetragsrechnung gibt die Vorsteuer aus der Aufteilung des Endbetrags (§ 35 Abs. 1 UStDV, #1101)
  if (!vorlage.taxShown && !vorlage.kleinbetrag) return 0;
  return positionen.reduce((sum, p) => (p.category === PRIVATENTNAHME ? sum : sum + abziehbareSteuer(p.tax, anteil)), 0);
}

/** Höchstens so viele Termine je Vorlage; zwölf Monate mit monatlichem Intervall brauchen 13 */
const HOECHSTENS_TERMINE = 60;

export async function dauerbelegPosten(k: Kontext): Promise<LiquiditaetsPosten[]> {
  const posten: LiquiditaetsPosten[] = [];
  for (const { vorlage } of await listDauerbelege()) {
    if (vorlage.status !== "aktiv" || vorlage.payment !== "bank") continue;
    const { gross } = dauerbelegSummen(vorlage.amounts);
    if (gross <= 0) continue;
    let termin = vorlage.nextDate;
    for (let i = 0; i < HOECHSTENS_TERMINE && termin <= k.bis && (!vorlage.endDate || termin <= vorlage.endDate); i++) {
      // Nach Belegdatum: Kleinunternehmer am Termin ziehen keine Vorsteuer ab
      const anteil = abziehbarerAnteil({ kleinunternehmer: k.kleinunternehmer(termin), ohneVorsteuerabzug: k.ohneVorsteuerabzug }, null);
      const vorsteuer = erwarteteVorsteuer(vorlage, anteil);
      posten.push({
        datum: dauerbelegFaellig(termin, vorlage.dueDays),
        betrag: gross,
        richtung: "aus",
        text: [vorlage.name, vorlage.supplierName].filter(Boolean).join(" · "),
        quelle: { art: "dauerbeleg", id: vorlage.id },
        sicherheit: "erwartet",
        ...(vorsteuer !== 0 ? { steuer: { betrag: -vorsteuer, datum: termin } } : {}),
      });
      termin = folgeTermin(termin, vorlage);
    }
  }
  return posten;
}
