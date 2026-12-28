import type { Discount } from "./rabatt.ts";
import { TAX_TREATMENTS, type TaxTreatment } from "./treatment.ts";

/*
 * Kaution als Position einer Rechnung (#1664). Sie ist eine Sicherheit, die der Kunde zurückbekommt, und kein Entgelt für die
 * Leistung (§ 10 Abs. 1 Satz 2 UStG, https://www.gesetze-im-internet.de/ustg_1980/__10.html): Sie zählt nur zum Gesamtbetrag, nie
 * zu Netto, Steuerzeilen und Erlös, und steht bis zur Rückzahlung als Verbindlichkeit (SKR03 1732, SKR04 3550).
 */

/** In der E-Rechnung steht die Kaution in der Kategorie E. Die Kategorien AE, K, G und O der übrigen Behandlungen lässt Haben daneben nicht zu */
const MIT_KAUTION: readonly (string | null)[] = [null, "E"];

interface BelegMitKaution {
  lines: readonly {
    kaution?: boolean | undefined;
    taxRate: number;
    unitPrice: number;
    discount?: Discount | null | undefined;
    arbeitskosten?: boolean | undefined;
  }[];
  taxTreatment: TaxTreatment;
  currency: string;
  variant: "abschlag" | "schluss" | null;
  skonto: readonly unknown[];
}

/** Eine Korrektur mindert das Entgelt je Steuersatz; wie sie eine Kaution mindert oder zurückgibt, bildet Haben noch nicht ab */
export const KORREKTUR_MIT_KAUTION = "Eine Rechnung mit Kaution lässt sich noch nicht korrigieren. Storniere sie und stell sie neu aus";

export const KAUTION_IN_KORREKTUR = "Eine Kaution geht nicht in einer Rechnungskorrektur";

/** `feld`: wo der Editor die Meldung zeigt, `position` an der Kaution selbst */
export interface KautionBefund {
  feld: "position" | "currency" | "tax" | "skonto";
  text: string;
}

const ODER_LEISTUNG = "oder berechne die Position als Leistung";

/** Was eine Rechnung mit Kaution ausschließt; null = in Ordnung oder ohne Kaution */
export function kautionBefund({ lines, taxTreatment, currency, variant, skonto }: BelegMitKaution): KautionBefund | null {
  const kautionen = lines.filter((line) => line.kaution);
  if (kautionen.length === 0) return null;
  if (variant !== null) return position("Eine Kaution geht nicht auf Abschlags- und Schlussrechnungen. Berechne die Position als Leistung");
  if (currency !== "EUR") return { feld: "currency", text: `Eine Kaution geht nur in Euro. Stell die Währung auf Euro ${ODER_LEISTUNG}` };
  if (!MIT_KAUTION.includes(TAX_TREATMENTS[taxTreatment].category))
    return {
      feld: "tax",
      text: `Eine Kaution geht nur mit Umsatzsteuer „Regulär“, „Kleinunternehmer“ oder einer steuerfreien Leistung im Inland. Wähle eine davon ${ODER_LEISTUNG}`,
    };
  // Der Satz gälte für den ganzen Zahlbetrag, die Kaution ist aber in voller Höhe zurückzuzahlen
  if (skonto.length > 0) return { feld: "skonto", text: `Mit einer Kaution geht kein Skonto. Entferne das Skonto ${ODER_LEISTUNG}` };
  if (kautionen.some((line) => line.taxRate !== 0)) return position("Eine Kaution hat keine Umsatzsteuer, ihr Steuersatz ist 0");
  if (kautionen.some((line) => line.unitPrice <= 0)) return position("Eine Kaution muss größer als 0 sein");
  if (kautionen.some((line) => line.discount)) return position("Auf eine Kaution gibt es keinen Rabatt");
  if (kautionen.some((line) => line.arbeitskosten)) return position("Eine Kaution zählt nicht zu den Arbeitskosten");
  return null;
}

const position = (text: string): KautionBefund => ({ feld: "position", text });

/** Nur die Meldung, für den Server */
export const kautionProblem = (beleg: BelegMitKaution): string | null => kautionBefund(beleg)?.text ?? null;
