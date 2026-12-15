import {
  amountError,
  type Berichtigung15a,
  type Berichtigung15aGrund,
  berichtigung15aSummen,
  type Cents,
  formatDecimal,
  KENNZAHL_GRENZE,
  parseEuro,
} from "@haben/core";
import type { FieldErrors } from "../../lib/use-submit-check.ts";

/*
 * Prüfung der Berichtigung nach § 15a auf der Seite Jahreserklärung (#3144): je Feld eine Meldung, mit den Regeln von
 * speichereBerichtigung15a (server/modules/jahreserklaerung/berichtigung-15a.ts), damit der Knopf nicht erst am Server scheitert
 */

export const BETRAEGE_15A = [
  "grundstueckeAbziehbar",
  "grundstueckeZurueck",
  "andereAbziehbar",
  "andereZurueck",
  "einmaligAbziehbar",
  "einmaligZurueck",
] as const satisfies readonly (keyof Berichtigung15a)[];

export type Betrag15a = (typeof BETRAEGE_15A)[number];

export type Formular15a = Record<Betrag15a, string> & { gruende: Berichtigung15aGrund[]; begruendung: string; notiz: string };

export type Feld15a = Betrag15a | "gruende" | "begruendung" | "notiz";

const BEISPIEL: Cents = 1_250_00;

/**
 * Leer ist 0; ein Minus gibt es nicht, denn was zurückzuzahlen ist, hat eigene Felder (anders als Kz 64 der Voranmeldung).
 * Nur am abziehbaren Betrag verweist die Meldung aufs Feld daneben.
 */
function betragFehler(feld: Betrag15a, text: string): string | null {
  if (text.trim() === "") return null;
  const cents = parseEuro(text);
  if (cents === null) return amountError("den Betrag", BEISPIEL, { optional: true });
  if (cents < 0)
    return feld.endsWith("Zurueck")
      ? "Trag den Betrag ohne Minus ein."
      : "Trag den Betrag ohne Minus ein: Was zurückzuzahlen ist, gehört in „Zurückzuzahlen“ daneben.";
  if (cents > KENNZAHL_GRENZE) return `Trag höchstens ${formatDecimal(KENNZAHL_GRENZE)} ein.`;
  return null;
}

/** Leere Beträge zählen als 0; null, solange einer nicht lesbar ist */
export function betraegeAusFormular(f: Formular15a): Record<Betrag15a, Cents> | null {
  const werte = BETRAEGE_15A.map((feld) => [feld, f[feld].trim() === "" ? 0 : parseEuro(f[feld])] as const);
  if (werte.some(([, cents]) => cents === null || cents < 0)) return null;
  return Object.fromEntries(werte) as Record<Betrag15a, Cents>;
}

export function formularAusEintrag(e: (Berichtigung15a & { notiz: string }) | null): Formular15a {
  const text = (cents: Cents) => (cents === 0 ? "" : formatDecimal(cents));
  return {
    ...(Object.fromEntries(BETRAEGE_15A.map((feld) => [feld, e ? text(e[feld]) : ""])) as Record<Betrag15a, string>),
    gruende: [...(e?.gruende ?? [])],
    begruendung: e?.begruendung ?? "",
    notiz: e?.notiz ?? "",
  };
}

export function berichtigung15aFehler(f: Formular15a): FieldErrors<Feld15a> {
  const betraege = Object.fromEntries(BETRAEGE_15A.map((feld) => [feld, betragFehler(feld, f[feld])])) as Record<Betrag15a, string | null>;
  const gelesen = betraegeAusFormular(f);
  const { abziehbar, zurueck } = berichtigung15aSummen(gelesen ? { ...gelesen, gruende: [] } : null);
  return {
    ...betraege,
    // Ohne Betrag gibt es nichts zu melden; die Meldung steht am ersten Betrag, dorthin geht der Fokus. Sie gibt deshalb keine
    // Art vor: Wer einen Firmenwagen meldet, soll den Betrag nicht bei den Grundstücken eintragen
    grundstueckeAbziehbar:
      betraege.grundstueckeAbziehbar ??
      (gelesen && abziehbar === 0 && zurueck === 0 ? "Trag mindestens einen Betrag ein, bei der Art, für die die Steuerberatung gerechnet hat." : null),
    // Ohne Grund meldet ELSTER einen Hinweis (USt_30931)
    gruende: f.gruende.length === 0 ? "Wähle mindestens einen Grund." : null,
    // Mit „andere Gründe“ ohne Begründung ebenso (USt_30935); ohne sie ist das Feld nicht zu sehen und geht nicht mit
    begruendung: !f.gruende.includes("andere")
      ? null
      : f.begruendung.trim() === ""
        ? "Beschreib die Nutzungsänderung für das Finanzamt."
        : f.begruendung.trim().length > 999
          ? "Die Begründung hat höchstens 999 Zeichen."
          : null,
    notiz:
      f.notiz.trim().length < 10
        ? "Notiere, woher die Beträge stammen, mindestens 10 Zeichen."
        : f.notiz.trim().length > 2000
          ? "Die Notiz hat höchstens 2.000 Zeichen."
          : null,
  };
}
