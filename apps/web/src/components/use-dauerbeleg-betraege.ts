import { type Cents, parseEuro } from "@haben/core";
import { useRef, useState } from "react";
import { aendereBetragszeile, betragszeileAus, betragszeileAusVorlage, steuerausweisUmschalten, type Betragszeile } from "../lib/betragszeile.ts";
import {
  aendereVorlagenZeile,
  anteilMitFlaeche,
  entnahmenFolgenPosition,
  neuePosition,
  nullNebenBetrag,
  ohneSteuerausweis,
  ohneSteuerausweisBeimLaden,
  steuerausweisZurueck,
  zeilenAusVorlage,
} from "../lib/dauerbeleg.ts";
import type { DauerbelegValues } from "../lib/dauerbeleg.ts";
import type { SteuerNachweis } from "./DauerbelegDokument.tsx";
import { RATES, type Rate } from "./DauerbelegTeile.tsx";

// Die Positionen des Dauerbelegs im Formular (DauerbelegForm): Laden, Umschalten der Umsatzsteuer, Hinzufügen und Entfernen

const KEIN_SATZ: Rate[] = [0];
let nextKey = 1;

/**
 * Betrag einer Zeile in Cent. Mit Steuerausweis Netto und Steuer wie eingegeben, ohne Steuer nur das Netto. Bei der
 * Kleinbetragsrechnung zählt nur der Endbetrag: Haben teilt ihn auf wie am Beleg (`kleinbetraegeAus`, § 35 Abs. 1 UStDV),
 * so wie es der Server nachrechnet.
 */
export function betragAus(zeile: Betragszeile, nachweis: SteuerNachweis, betrag: { net: Cents; tax: Cents } | null | undefined) {
  // Die Zeilen teilen Betragszeile mit dem Beleg, der auch einen eigenen Satz kennt (#696); eine Vorlage wählt nur aus RATES
  const a = { ...zeile, taxRate: zeile.taxRate as Rate };
  if (nachweis === "kleinbetrag") {
    return betrag ? { taxRate: a.taxRate, ...betrag, valid: true } : { taxRate: a.taxRate, net: 0, tax: 0, valid: false };
  }
  const net = parseEuro(a.net);
  const tax = nachweis === "ausweis" ? parseEuro(a.tax) : 0;
  return { taxRate: a.taxRate, net: net ?? 0, tax: tax ?? 0, valid: net !== null && net >= 0 && tax !== null && tax >= 0 };
}

/**
 * Beträge je Satz und was das Dokument zur Steuer sagt. Bei der Kleinbetragsrechnung ist der Endbetrag die einzige Eingabe:
 * Ein anderer Satz teilt ihn neu auf, statt die Steuer aus dem verborgenen Netto zu rechnen (10,00 € + 1,90 € folgt auch aus
 * dem Netto, Review #1996); beim Wechsel bleibt der bisher sichtbare Betrag der Endbetrag.
 */
export function useBetraege(initial: Pick<DauerbelegValues, "amounts" | "taxShown" | "kleinbetrag">) {
  const [nachweis, setNachweis] = useState<SteuerNachweis>(initial.taxShown ? "ausweis" : initial.kleinbetrag ? "kleinbetrag" : "keine");
  // Stand vor dem Wechsel auf „Nicht ausgewiesen“, damit der Weg zurück nichts ändert (steuerausweisZurueck)
  const vorKeine = useRef<{ von: SteuerNachweis; vorher: Betragszeile[]; ohne: Betragszeile[] } | null>(null);
  const [amounts, setAmounts] = useState<Betragszeile[]>(() => {
    // Eine Entnahme nach Fläche kommt mit ihrer Position als eine Zeile ins Formular (#2812): Die Fläche teilt den ganzen
    // Betrag, den dann die Position trägt; erst das Speichern spaltet die Entnahme wieder ab.
    const geladen = zeilenAusVorlage(initial.amounts);
    const zeilen = geladen.map((a, i) => {
      const zeile = betragszeileAusVorlage(nextKey++, a, initial.taxShown || initial.kleinbetrag, nullNebenBetrag(geladen, i));
      // Jede Zeile braucht ihren Schlüssel, damit eine Entnahme auf ihre Ausgangsposition verweisen kann (#2812)
      const mitSchluessel = { ...zeile, zeilenKey: zeile.zeilenKey ?? crypto.randomUUID() };
      return initial.kleinbetrag ? { ...mitSchluessel, basis: "gross" as const } : mitSchluessel;
    });
    // Ohne Steuerausweis steht jede Position mit 0 %, auch eine ältere Vorlage mit anderem Satz und ohne Steuer
    return initial.taxShown || initial.kleinbetrag ? zeilen : ohneSteuerausweisBeimLaden(zeilen);
  });

  // Selbst geschuldete Steuer (§ 13b) gibt es am Dauerbeleg nicht; eine Entnahme nach Fläche folgt dem Satz ihrer Position
  function updateAmount(key: number, patch: Partial<Omit<Betragszeile, "key">>) {
    setAmounts((prev) => aendereVorlagenZeile(prev, key, patch));
  }

  function updateKostenstelle(key: number, feld: "kost1Id" | "kost2Id", id: string | null) {
    setAmounts((prev) => prev.map((zeile) => (zeile.key === key ? { ...zeile, [feld]: id } : zeile)));
  }

  function chooseNachweis(neu: SteuerNachweis) {
    const bisher = nachweis;
    const gemerkt = vorKeine.current;
    setNachweis(neu);
    // Danach trägt jede Entnahme nach Fläche den Satz ihrer Position, auch eine, die es vor „keine“ nicht gab
    const umschalten = (prev: Betragszeile[]): Betragszeile[] => {
      const umgeschaltet = steuerausweisUmschalten(prev, neu !== "keine");
      if (neu === "keine") {
        const ohne = ohneSteuerausweis(umgeschaltet);
        vorKeine.current = { von: bisher, vorher: prev, ohne };
        return ohne;
      }
      // Zurück, woher man kam: unberührte Positionen wie vorher, ein Fehlklick ändert nichts (steuerausweisZurueck)
      if (bisher === "keine" && gemerkt?.von === neu) return steuerausweisZurueck(umgeschaltet, gemerkt);
      if (neu !== "kleinbetrag") return umgeschaltet;
      // Ohne Steuer war das Netto sichtbar, mit Steuerausweis das Brutto
      return umgeschaltet.map((zeile, i) => aendereBetragszeile(zeile, { gross: bisher === "keine" ? prev[i]!.net : prev[i]!.gross }, false));
    };
    setAmounts((prev) => entnahmenFolgenPosition(umschalten(prev)));
  }

  /**
   * Eine Position mit Kategorie und eigenem Konto der letzten und deren erstem freien Satz, wie am Beleg (#2274). Ist dort jeder Satz
   * vergeben, kommt sie ohne Kategorie: Gewählt wird sie dann an der Position, der doppelte Satz meldet sich am Feld.
   */
  function addRate() {
    setAmounts((prev) => {
      // Ohne Steuerausweis gibt es nur 0 %: Trägt die Kategorie ihn schon, kommt die Position ohne Kategorie
      const { taxRate, ...kategorie } = neuePosition(prev, nachweis === "keine" ? KEIN_SATZ : RATES);
      return [...prev, { ...betragszeileAus(nextKey++, taxRate, 0, 0, true, false), ...kategorie, zeilenKey: crypto.randomUUID() }];
    });
  }

  /**
   * Eine Entnahme nach Fläche unter der Position (#2812): Ihre Beträge entstehen beim Speichern aus der Fläche. Steht darunter
   * schon eine Entnahme (Privatanteil nach Prozent aus #1975), wird sie zur Zeile nach Fläche, statt eine zweite anzulegen.
   */
  function addFlaeche(key: number) {
    setAmounts((prev) => anteilMitFlaeche(prev, key, nextKey++));
  }

  /** Mit der Position geht ihre Unterzeile mit; ein Verweis ins Leere wäre keine Fläche mehr (#2812) */
  function removeAmount(key: number) {
    setAmounts((prev) => {
      const weg = prev.find((x) => x.key === key);
      return prev.filter((x) => x.key !== key && (weg?.zeilenKey === undefined || x.parentKey !== weg.zeilenKey));
    });
  }

  return { nachweis, amounts, chooseNachweis, updateAmount, updateKostenstelle, removeAmount, addRate, addFlaeche };
}
