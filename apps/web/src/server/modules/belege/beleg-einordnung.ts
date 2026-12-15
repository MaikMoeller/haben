import { z } from "zod";

/*
 * Beleg oder nicht (#2353, #3007). Eigene Datei, weil `extraction-schema.ts` an der Zeilengrenze steht: Die Felder hier
 * gehen als Teil desselben Schemas an das Modell, die Entscheidung daraus fällt in `belegEinordnung`.
 */

/**
 * Die Felder der Antwort, die über den Belegcharakter entscheiden. Eine Vertragsbestätigung nennt den ersten Abschlag
 * als künftige Forderung und trägt Vertrags-, Kunden- oder Zählernummern; beides ist keine Ausgabe und keine
 * Rechnungsnummer.
 */
export const belegEinordnungSchema = {
  // Beilagen aus dem Postfach (#2353): AGB, Kataloge, Prüfprotokolle … Ältere Antworten ohne das Feld gelten als Beleg
  keinBeleg: z
    .boolean()
    .default(false)
    .describe(
      "true, wenn das Dokument gar kein Beleg über eine Ausgabe ist, etwa AGB, Angebot, Katalog, Prüfprotokoll oder eine Vertragsbestätigung; der Grund steht dann in hinweis",
    ),
  kuenftigeForderung: z
    .boolean()
    .default(false)
    .describe(
      "true, wenn der genannte Betrag erst künftig fällig wird (Abschlag, Rate, Vorschreibung, Vorauszahlung) und das Dokument keine Leistung abrechnet: Vertragsbestätigung, Willkommensschreiben; sonst false",
    ),
  abschlagszahlung: z
    .boolean()
    .default(false)
    .describe(
      "true, wenn das Dokument einen Abschlag oder eine Vorauszahlung auf eine noch nicht erbrachte Leistung nennt oder ankündigt, auch als Abschlagsplan mit ausgewiesener Steuer oder als Anschreiben zum ersten Abschlag; false, wenn es eine erbrachte Leistung abrechnet oder eine Ratenzahlung über eine erbrachte Lieferung ist",
    ),
  vertragsnummer: z
    .array(z.string())
    .default([])
    .describe(
      "Liste aller Vertrags-, Kunden-, Zähler- und Geschäftsnummern, die das Dokument nennt, jede so, wie sie gedruckt steht; die Rechnungsnummer gehört nicht hinein; nennt das Dokument keine, bleibt die Liste leer",
    ),
};

/** Hinweis am Beleg, wenn ein Schreiben eine Rechnungsnummer trägt, aber nichts abrechnet (#3011) */
export const ABSCHLAG_HINWEIS = "Angekündigter Abschlag, keine abgerechnete Leistung.";

/** Nur diese Angaben braucht die Entscheidung; ältere Antworten ohne die Felder gelten als Beleg */
type Angaben = {
  keinBeleg?: boolean;
  kuenftigeForderung?: boolean;
  /** Abschlag oder Vorauszahlung auf eine noch nicht erbrachte Leistung (#3011); ältere Antworten ohne das Feld */
  abschlagszahlung?: boolean;
  /** Liste seit #3011; ältere Antworten trugen eine einzelne Nummer als Zeichenkette */
  vertragsnummer?: readonly string[] | string | null;
  rechnungsnummer?: string | null;
};

/** Trennung weg: dieselbe Nummer wird auf dem Beleg in Gruppen gedruckt, mal mit Punkt, mal mit Bindestrich */
const nurZeichen = (nummer: string) => nummer.replace(/[\s./·-]/g, "");

/** Alle Nummern der Antwort, auch die einzelne einer älteren Antwort (#3011: Liste aller Vertrags-, Kunden- und Zählernummern) */
const nummernAus = (feld: Angaben["vertragsnummer"]) =>
  (typeof feld === "string" ? [feld] : (feld ?? [])).map((nummer) => nurZeichen(nummer ?? "")).filter((nummer) => nummer !== "");

/**
 * Beleg oder nicht, und welche Nummer als Rechnungsnummer bleibt (#3007, #3011). Eine künftige Forderung ohne abgerechnete
 * Leistung ist kein Beleg, solange das Dokument keine eigene Rechnungsnummer trägt; eine Abschlagsrechnung rechnet ab
 * und bleibt eine. Steht die gelesene Nummer in der Liste der Vertrags-, Kunden- und Zählernummern, ist sie keine
 * Rechnungsnummer: verglichen wird die ganze Nummer, nicht ihr Anfang. Sie fällt weg, sobald das Dokument kein Beleg
 * ist — einem echten Beleg die Nummer zu nehmen brächte die Dublettenwarnung zum Schweigen. Ein Beleg, der eine
 * Rechnungsnummer trägt und trotzdem nichts abrechnet, bekommt den Hinweis `angekuendigterAbschlag` (#3011).
 *
 * Der Hinweis hängt an der Abschlagszahlung, nicht an der Einordnung: Ein Abschlagsplan mit Entgelt und ausgewiesener
 * Steuer ist die Rechnung über die Abschläge (§ 14 Abs. 4 UStG mit § 31 Abs. 1 UStDV) und meldet deshalb keine künftige
 * Forderung, rechnet aber ebenfalls keine Leistung ab. Er bleibt ein Beleg und trägt den Hinweis trotzdem (B3 zu #3011).
 */
export function belegEinordnung(extraction: Angaben): {
  keinBeleg: boolean;
  rechnungsnummer: string;
  /** Das Schreiben trägt eine Rechnungsnummer, rechnet aber nichts ab: Hinweis am Beleg (#3011) */
  angekuendigterAbschlag: boolean;
} {
  const rechnungsnummer = extraction.rechnungsnummer?.trim().slice(0, 100) ?? "";
  const nurVertragsnummer = rechnungsnummer !== "" && nummernAus(extraction.vertragsnummer).includes(nurZeichen(rechnungsnummer));
  const ankuendigung = extraction.kuenftigeForderung === true && (rechnungsnummer === "" || nurVertragsnummer);
  const keinBeleg = extraction.keinBeleg === true || ankuendigung;
  return {
    keinBeleg,
    rechnungsnummer: nurVertragsnummer && keinBeleg ? "" : rechnungsnummer,
    // Eine angekündigte Zahlung mit eigener Rechnungsnummer bleibt ein Beleg, der Nutzer entscheidet
    angekuendigterAbschlag: !keinBeleg && (extraction.kuenftigeForderung === true || extraction.abschlagszahlung === true),
  };
}
