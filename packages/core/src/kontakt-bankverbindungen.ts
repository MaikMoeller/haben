import { compactIban } from "./sepa-text.ts";

/**
 * Bankverbindungen eines Kontakts (#915), als Liste am Kontakt wie die Kontaktwege (#912). Unter den aktiven ist genau
 * eine bevorzugt: An sie überweist Haben, und sie steht im Feld `iban` des Kontakts. Eine deaktivierte bleibt sichtbar,
 * zählt aber nicht mehr als bekannt.
 */
export interface KontaktBankverbindung {
  /** Ohne Leerzeichen, in Großbuchstaben */
  iban: string;
  bic: string;
  kontoinhaber: string;
  /** Freier Name, etwa „Hausbank“ */
  bezeichnung: string;
  bevorzugt: boolean;
  aktiv: boolean;
}

export const MAX_KONTAKT_BANKVERBINDUNGEN = 10;

/** Was Haben vom Kontakt dafür liest */
export interface KontaktMitBank {
  iban?: string | null;
  bankverbindungen?: readonly KontaktBankverbindung[] | null;
}

const nurIban = (iban: string): KontaktBankverbindung => ({ iban, bic: "", kontoinhaber: "", bezeichnung: "", bevorzugt: true, aktiv: true });

/** Die Liste des Kontakts, jede IBAN ohne Leerzeichen (ein alter Stand kann noch welche haben); trägt er nur das Feld `iban`, ist das seine bevorzugte */
export function kontaktBankverbindungen({ iban, bankverbindungen }: KontaktMitBank): readonly KontaktBankverbindung[] {
  if (bankverbindungen && bankverbindungen.length > 0) return bankverbindungen.map((b) => ({ ...b, iban: compactIban(b.iban) }));
  const einzige = compactIban(iban ?? "");
  return einzige ? [nurIban(einzige)] : [];
}

/** Alle aktiven Bankverbindungen, die bevorzugte zuerst */
export function aktiveBankverbindungen(kontakt: KontaktMitBank): KontaktBankverbindung[] {
  const aktive = kontaktBankverbindungen(kontakt).filter((b) => b.aktiv);
  return [...aktive.filter((b) => b.bevorzugt), ...aktive.filter((b) => !b.bevorzugt)];
}

/** IBANs, die beim Kontakt als bekannt gelten, die bevorzugte zuerst */
export const bekannteIbans = (kontakt: KontaktMitBank): string[] => aktiveBankverbindungen(kontakt).map((b) => compactIban(b.iban));

/** Die bevorzugte IBAN für das Feld `iban`; leer, wenn keine aktiv ist */
export function bevorzugteIban(liste: readonly KontaktBankverbindung[]): string {
  return liste.find((b) => b.bevorzugt)?.iban ?? "";
}

/** Macht diese IBAN zur einzigen bevorzugten */
const bevorzuge = (liste: readonly KontaktBankverbindung[], iban: string) => liste.map((b) => ({ ...b, bevorzugt: b.iban === iban }));

/**
 * Die Liste mit einer Bankverbindung mehr: als bevorzugte, wenn sie es sein soll oder keine andere aktiv ist, sonst als
 * weitere. Steht die IBAN schon da, wird sie wieder aktiv und bekommt nur, was die neue Angabe nennt.
 */
export function mitBankverbindung(liste: readonly KontaktBankverbindung[], neu: KontaktBankverbindung): KontaktBankverbindung[] {
  const vorhanden = liste.find((b) => b.iban === neu.iban);
  const eintrag: KontaktBankverbindung = {
    iban: neu.iban,
    bic: neu.bic || (vorhanden?.bic ?? ""),
    kontoinhaber: neu.kontoinhaber || (vorhanden?.kontoinhaber ?? ""),
    bezeichnung: neu.bezeichnung || (vorhanden?.bezeichnung ?? ""),
    bevorzugt: vorhanden?.bevorzugt ?? false,
    aktiv: true,
  };
  const danach = vorhanden ? liste.map((b) => (b === vorhanden ? eintrag : b)) : [...liste, eintrag];
  return neu.bevorzugt || bevorzugteIban(danach) === "" ? bevorzuge(danach, neu.iban) : danach;
}

/**
 * Die Liste zu einem Aufruf, der nur `iban` nennt (API, Import, Umzug). Eine unbekannte ersetzt die bevorzugte samt BIC und
 * Kontoinhaber, wie das Feld bisher; eine schon hinterlegte wird die bevorzugte. Leer entfernt sie. Null, wo ein Mensch
 * entscheiden muss, wohin Haben überweist: wenn offen bliebe, welche der weiteren gilt, und bei einer deaktivierten.
 */
export function bankverbindungenAusIban(iban: string, bisher: readonly KontaktBankverbindung[]): KontaktBankverbindung[] | null {
  const neu = compactIban(iban);
  if (neu === bevorzugteIban(bisher)) return [...bisher];
  const weitere = bisher.filter((b) => !b.bevorzugt);
  if (neu === "") return weitere.some((b) => b.aktiv) ? null : weitere;
  const vorhanden = bisher.find((b) => b.iban === neu);
  if (vorhanden) return vorhanden.aktiv ? mitBankverbindung(bisher, nurIban(neu)) : null;
  return bisher.some((b) => b.bevorzugt) ? bisher.map((b) => (b.bevorzugt ? nurIban(neu) : b)) : [...bisher, nurIban(neu)];
}

/** Was an der Liste nicht stimmt, sonst null */
export function bankverbindungenProblem(liste: readonly KontaktBankverbindung[]): string | null {
  if (new Set(liste.map((b) => compactIban(b.iban))).size !== liste.length) return "Eine IBAN steht doppelt in den Bankverbindungen.";
  if (liste.some((b) => b.bevorzugt && !b.aktiv)) return "Eine deaktivierte Bankverbindung kann nicht bevorzugt sein.";
  if (liste.some((b) => b.aktiv) && liste.filter((b) => b.bevorzugt).length !== 1) return "Genau eine aktive Bankverbindung ist bevorzugt.";
  return null;
}
