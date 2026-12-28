import { compactIban } from "./sepa-text.ts";

/**
 * Abgleich der IBAN aus einer E-Rechnung (EN 16931, BT-84 „Payment account identifier“) mit der IBAN im Kontakt des
 * Lieferanten (#410). Eine geänderte Bankverbindung in einer Rechnung ist ein bekanntes Betrugsmuster (abgefangene
 * Rechnung, ausgetauschte IBAN); deshalb gilt eine abweichende IBAN erst nach ausdrücklicher Entscheidung je Beleg, und
 * nur für genau dieses Paar aus Kontakt- und Rechnungs-IBAN. Hat der Kontakt keine IBAN, gilt die der E-Rechnung erst,
 * wenn sie für diesen Beleg ausdrücklich bestätigt ist (Entscheidung ohne Kontakt-IBAN).
 *
 * Führt der Kontakt mehrere Bankverbindungen (#915), sind alle aktiven bekannt; am Beleg lässt sich eine davon wählen.
 */

/** „bankverbindung“: ausdrücklich gewählte Bankverbindung des Kontakts, auch ohne Abweichung (#915) */
export type IbanWahl = "kontakt" | "e-rechnung" | "bankverbindung";

export interface IbanQuellen {
  /** Bevorzugte IBAN im Kontakt des Lieferanten, leer = keine */
  kontaktIban: string | null;
  /** Weitere aktive IBANs des Kontakts (#915) */
  weitereIbans?: readonly string[];
  /** Im Kontakt deaktivierte IBANs (#915): An sie geht nichts, auch nicht nur für einen Beleg */
  deaktivierteIbans?: readonly string[];
  /** IBAN aus der E-Rechnung (BT-84), leer = keine */
  rechnungsIban: string | null;
}

export interface IbanEntscheidung {
  /** Bevorzugte IBAN im Kontakt beim Entscheiden, bei „bankverbindung“ die gewählte; null = Kontakt ohne IBAN, die der E-Rechnung bestätigt */
  kontaktIban: string | null;
  /** null nur bei „bankverbindung“ an einem Beleg ohne IBAN aus einer E-Rechnung */
  rechnungsIban: string | null;
  wahl: IbanWahl;
  am: Date;
  /** Wer entschieden hat (Name oder Kennung) */
  von: string;
}

export type IbanAbgleich =
  | { art: "keine" }
  | { art: "ungeprueft"; rechnungsIban: string; entscheidung: IbanEntscheidung | null }
  /** Der Kontakt kennt die IBAN der E-Rechnung, als bevorzugte oder als weitere; `dagegen`: Der Beleg geht trotzdem nicht dorthin */
  | { art: "gleich"; rechnungsIban: string; dagegen?: Dagegen }
  | { art: "abweichend"; kontaktIban: string; rechnungsIban: string; entscheidung: IbanEntscheidung | null };

/** Am Beleg gegen die IBAN der E-Rechnung entschieden (#915) */
export interface Dagegen {
  /** Wohin der Beleg stattdessen geht */
  iban: string;
  entscheidung: IbanEntscheidung;
  /** Die gewählte gilt nicht mehr, deshalb die bevorzugte des Kontakts */
  entfallen: boolean;
}

const kompakt = (iban: string | null) => (iban && iban.trim() !== "" ? compactIban(iban) : null);

/** Bekannte IBANs des Kontakts, die bevorzugte zuerst */
const bekannte = ({ kontaktIban, weitereIbans = [] }: IbanQuellen) => [kontaktIban, ...weitereIbans].map(kompakt).filter((iban) => iban !== null);

/** Hat der Kontakt die IBAN der E-Rechnung deaktiviert? Dann gibt sie nur „Im Kontakt speichern“ wieder frei */
export const rechnungsIbanDeaktiviert = ({ rechnungsIban, deaktivierteIbans = [] }: IbanQuellen) =>
  deaktivierteIbans.some((iban) => kompakt(iban) === kompakt(rechnungsIban));

/** Die jüngste Entscheidung zur IBAN der E-Rechnung, auch wenn sie nicht mehr passt; ersetzte ältere zählen nie */
function juengsteEntscheidung({ rechnungsIban }: IbanQuellen, entscheidungen: IbanEntscheidung[]): IbanEntscheidung | null {
  const zurRechnung = entscheidungen.filter((e) => kompakt(e.rechnungsIban) === kompakt(rechnungsIban));
  return zurRechnung.sort((a, b) => b.am.getTime() - a.am.getTime())[0] ?? null;
}

/**
 * Die Entscheidung, die gilt: nur die jüngste zur IBAN der E-Rechnung, und nur, solange sie noch passt. Eine zur Abweichung
 * passt nur für genau dieses Paar aus bevorzugter und Rechnungs-IBAN, eine gewählte Bankverbindung, solange der Kontakt sie
 * führt. Passt die jüngste nicht mehr, lebt keine ersetzte ältere auf: Dann ist neu zu entscheiden.
 */
function geltendeEntscheidung(quellen: IbanQuellen, entscheidungen: IbanEntscheidung[]): IbanEntscheidung | null {
  const juengste = juengsteEntscheidung(quellen, entscheidungen);
  if (!juengste) return null;
  const { wahl } = juengste;
  const gewaehlt = kompakt(juengste.kontaktIban);
  if (wahl === "bankverbindung") return gewaehlt !== null && bekannte(quellen).includes(gewaehlt) ? juengste : null;
  if (wahl === "e-rechnung" && rechnungsIbanDeaktiviert(quellen)) return null;
  return gewaehlt === kompakt(quellen.kontaktIban) ? juengste : null;
}

/**
 * Wer sich am Beleg gegen die IBAN der E-Rechnung entschieden hat, überweist nie still doch dorthin, auch wenn sie erst danach
 * in den Kontakt kam, etwa über einen anderen Beleg (#915). Gilt die gewählte nicht mehr, ist es die bevorzugte.
 */
function dagegenEntschieden(quellen: IbanQuellen, rechnungsIban: string, entscheidungen: IbanEntscheidung[]): Dagegen | null {
  const entscheidung = juengsteEntscheidung(quellen, entscheidungen);
  if (!entscheidung || entscheidung.wahl === "e-rechnung") return null;
  const entfallen = geltendeEntscheidung(quellen, entscheidungen) === null;
  const iban = kompakt(entfallen ? quellen.kontaktIban : entscheidung.kontaktIban);
  return iban === null || iban === rechnungsIban ? null : { iban, entscheidung, entfallen };
}

/** Was der Beleg über die IBAN sagt; Entscheidungen in beliebiger Reihenfolge, die jüngste gilt, wenn sie noch passt */
export function ibanAbgleich(quellen: IbanQuellen, entscheidungen: IbanEntscheidung[]): IbanAbgleich {
  const kontaktIban = kompakt(quellen.kontaktIban);
  const rechnungsIban = kompakt(quellen.rechnungsIban);
  if (!rechnungsIban) return { art: "keine" };
  if (bekannte(quellen).includes(rechnungsIban)) {
    const dagegen = dagegenEntschieden(quellen, rechnungsIban, entscheidungen);
    return { art: "gleich", rechnungsIban, ...(dagegen && { dagegen }) };
  }
  const entscheidung = geltendeEntscheidung(quellen, entscheidungen);
  if (!kontaktIban) return { art: "ungeprueft", rechnungsIban, entscheidung };
  return { art: "abweichend", kontaktIban, rechnungsIban, entscheidung };
}

export type GeltendeIban =
  /** `entfallen`: Die am Beleg gewählte gilt nicht mehr, deshalb die bevorzugte des Kontakts */
  | { iban: string; herkunft: "kontakt" | "e-rechnung"; entschieden?: true; entfallen?: true }
  /** Ohne IBAN, oder abweichend und noch nicht entschieden (offen) */
  | { iban: null; herkunft: null; offen?: true };

/** Welche IBAN für eine Überweisung gilt; abweichend ohne Entscheidung keine */
export function geltendeIban(quellen: IbanQuellen, entscheidungen: IbanEntscheidung[]): GeltendeIban {
  const gewaehlt = geltendeEntscheidung(quellen, entscheidungen);
  if (gewaehlt?.wahl === "bankverbindung") return { iban: kompakt(gewaehlt.kontaktIban)!, herkunft: "kontakt", entschieden: true };
  // Eine gewählte, die der Kontakt nicht mehr führt, fällt nie still weg
  const entfallen = juengsteEntscheidung(quellen, entscheidungen)?.wahl === "bankverbindung";
  const bevorzugte = (iban: string): GeltendeIban => ({ iban, herkunft: "kontakt", ...(entfallen && { entschieden: true, entfallen: true }) });
  const abgleich = ibanAbgleich(quellen, entscheidungen);
  switch (abgleich.art) {
    case "keine": {
      const kontaktIban = kompakt(quellen.kontaktIban);
      return kontaktIban ? bevorzugte(kontaktIban) : { iban: null, herkunft: null };
    }
    case "ungeprueft":
      // Ohne IBAN am Kontakt nur nach ausdrücklicher Bestätigung (#410)
      return abgleich.entscheidung ? { iban: abgleich.rechnungsIban, herkunft: "e-rechnung", entschieden: true } : { iban: null, herkunft: null, offen: true };
    case "gleich": {
      const { dagegen } = abgleich;
      if (!dagegen) return bevorzugte(abgleich.rechnungsIban);
      return { iban: dagegen.iban, herkunft: "kontakt", entschieden: true, ...(dagegen.entfallen && { entfallen: true }) };
    }
    case "abweichend": {
      const e = abgleich.entscheidung;
      if (!e) return { iban: null, herkunft: null, offen: true };
      return e.wahl === "e-rechnung"
        ? { iban: abgleich.rechnungsIban, herkunft: "e-rechnung", entschieden: true }
        : { iban: abgleich.kontaktIban, herkunft: "kontakt", entschieden: true };
    }
  }
}

/** IBAN in Vierergruppen, wie auf Papier und im Online-Banking */
export function gruppierteIban(iban: string): string {
  return compactIban(iban)
    .replace(/(.{4})/g, "$1 ")
    .trim();
}
