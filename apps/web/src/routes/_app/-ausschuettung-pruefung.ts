import { amountError, parseEuro, wirtschaftsjahrZu } from "@haben/core";
import type { FieldErrors } from "../../lib/use-submit-check.ts";

/** Höchstbetrag einer Ausschüttung wie im Schema des Servers (`ausschuettungSchema`) */
const HOECHSTBETRAG = 100_000_000_000_00;

/**
 * Fehler beim Berechnen des Steuerabzugs einer Ausschüttung (#1277): je Feld eine Meldung, Grenzen wie der Server. Auszahlungstag
 * vor dem Beschluss und Geschäftsjahr nach dessen Jahr nimmt das Schema an, `ausschuettungVorschlag` sperrt dann das Buchen.
 * Das Jahr des Beschlusses ist sein Wirtschaftsjahr (#2880); `beginnMonat` ist der Beginn des Wirtschaftsjahres der Firma.
 */
export function ausschuettungFehler(
  {
    beschluss,
    auszahlungstag,
    geschaeftsjahr,
    betrag,
  }: {
    beschluss: string;
    auszahlungstag: string;
    geschaeftsjahr: string;
    betrag: string;
  },
  beginnMonat = 1,
): FieldErrors<"beschluss" | "auszahlungstag" | "geschaeftsjahr" | "betrag"> {
  const jahr = Number(geschaeftsjahr.trim());
  const beschlussjahr = beschluss ? wirtschaftsjahrZu(beschluss, { beginnMonat }).jahr : 0;
  const brutto = parseEuro(betrag);
  const jahrGueltig = /^\d{4}$/.test(geschaeftsjahr.trim()) && jahr >= 1900 && jahr <= 2999;
  return {
    beschluss: beschluss ? null : "Wähle das Datum des Beschlusses.",
    auszahlungstag: auszahlungstag && beschluss && auszahlungstag < beschluss ? "Wähle einen Tag ab dem Beschluss." : null,
    geschaeftsjahr: !jahrGueltig
      ? "Trag das Geschäftsjahr vierstellig ein, etwa 2025."
      : beschluss && jahr > beschlussjahr
        ? `Trag ein Geschäftsjahr bis ${beschlussjahr} ein, etwa ${beschlussjahr - 1}.`
        : null,
    betrag: brutto !== null && brutto > 0 && brutto <= HOECHSTBETRAG ? null : amountError("einen Betrag über 0", 3_000_000),
  };
}
