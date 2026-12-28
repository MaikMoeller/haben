import { ibanProblem, normalizeUstId, plzProblem, ustIdEingabeProblem } from "@haben/core";
import { UserError } from "../../errors.ts";

/** Fehler aus dem Speichern eines Kontakts; `felder`, wenn ein Wert der Auslöser war. */
export class ContactError extends UserError {}

/** Felder, die die Prüfungen lesen; ContactInput und der aktuelle Stand aus der Datenbank passen darauf. */
type ContactFelder = { plz: string; land: string; ustId: string };

/**
 * PLZ je Land (#914) für Formular und API. Nicht in insertContact: Die Übernahme aus einer anderen Instanz und die
 * Umzüge nehmen die PLZ, wie sie dort stand; der CSV-Import meldet sie schon in der Vorschau (contactCandidates).
 * Beim Ändern nur, wenn PLZ oder Land sich ändern: Eine alte PLZ hält das Speichern anderer Felder nicht auf, auch
 * nicht ein PATCH der API.
 */
export function assertPlz(input: ContactFelder, bisher?: { plz: string; land: string }) {
  if (bisher && bisher.plz === input.plz.trim() && bisher.land === input.land) return;
  const problem = plzProblem(input.land, input.plz);
  if (problem) throw new ContactError(problem, { felder: ["plz"] });
}

/**
 * IBAN und USt-IdNr. beim Speichern wie beim Verwenden: Prüfziffer (ISO 13616) und Aufbau je Land (wie beim
 * Festschreiben einer Lieferung, #1433), damit ein Tippfehler nicht erst beim Überweisen oder beim BZSt auffällt.
 * Nicht in insertContact: Umzüge und Übernahme nehmen die Werte, wie sie dort standen, und der CSV-Import meldet beide
 * schon in der Vorschau. Wie die PLZ blockt beim Ändern nur ein Wert, der neu ungültig ist (#914; bei der IBAN
 * assertBankfelder in kontakt-bankverbindungen.ts).
 */
export function assertIban(iban: string) {
  const problem = ibanProblem(iban);
  if (problem) throw new ContactError(problem, { felder: ["iban"] });
}

export function assertUstId(input: ContactFelder, bisher?: string) {
  if (bisher !== undefined && normalizeUstId(bisher) === normalizeUstId(input.ustId)) return;
  const problem = ustIdEingabeProblem(input.ustId);
  if (problem) throw new ContactError(problem, { felder: ["ustId"] });
}
