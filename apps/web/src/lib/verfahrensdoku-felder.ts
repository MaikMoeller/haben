import { ANGABEN_FELDER, type AngabeFeld } from "@speicherstadt/gobd-kern/verfahrensdoku";

/**
 * Felder der Angaben zum Betrieb, für Formular und Dokument. „Kasse“ (#3378) steht hier und nicht in
 * @speicherstadt/gobd-kern, weil nur Haben ein Kassenbuch führt; es gilt erst, wenn das Kassenbuch Zeilen hat.
 */
export const KASSE_FELD = {
  label: "Kasse",
  hinweis: "Wer die Kasse führt und wer vertritt, wo das Geld liegt, wie oft gezählt wird und was bei einer Differenz geschieht.",
  luecke: "Kassenführung (wer führt und vertritt, wo das Geld liegt, wie oft gezählt wird, was bei einer Differenz geschieht)",
  max: 5000,
  mehrzeilig: true,
  quelle: "GoBD Rz. 100 (internes Kontrollsystem)",
} as const satisfies AngabeFeld;

export const BETRIEB_FELDER = { ...ANGABEN_FELDER, kasse: KASSE_FELD };
