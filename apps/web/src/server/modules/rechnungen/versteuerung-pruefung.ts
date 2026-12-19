import type { Db, Tx } from "../../db/index.ts";
import { type Company, kleinunternehmerStand, versteuerungForYear } from "../stammdaten/index.ts";
import { kalenderjahr, kalenderjahrZeitraum, kleinunternehmerAm } from "@haben/core";

const VERSTEUERUNG = { soll: "Soll-Versteuerung", ist: "Ist-Versteuerung" } as const;

/**
 * Gebucht wird nach der aktuellen Versteuerung, die Voranmeldung rechnet das Jahr aber nach der, die dort galt
 * (versteuerungForYear). Nach einem Wechsel zum Jahreswechsel stünde die Steuer einer Rechnung im Vorjahr sonst
 * zweimal in der Anmeldung (Soll → Ist) oder gar nicht (Ist → Soll). Beim Festschreiben und bei der Übernahme einer
 * Fremdrechnung gleichermaßen; leere Liste = in Ordnung. Ein Jahr als Kleinunternehmer hat keine Voranmeldung (§ 19
 * Abs. 1 Satz 2 UStG), dort entfällt die Prüfung, wie die Firma heute auch besteuert wird; nach dem Wechsel zum
 * Kleinunternehmer gilt sie für ein regelbesteuertes Jahr davor weiter, etwa für eine Rechnung mit Umsatzsteuer über eine
 * Leistung aus dieser Zeit (#2938).
 */
export async function versteuerungIssues(company: Company, issueDate: string, q: Db | Tx): Promise<string[]> {
  const year = kalenderjahr(issueDate);
  const booked = await versteuerungForYear(year, q);
  if (booked === company.versteuerung) return [];
  if (kleinunternehmerAm(await kleinunternehmerStand(q), kalenderjahrZeitraum(year).bis)) return [];
  return [
    `Das Jahr ${year} ist nach ${VERSTEUERUNG[booked]} gebucht, eingestellt ist jetzt ${VERSTEUERUNG[company.versteuerung]}; bitte ein Rechnungsdatum im laufenden Jahr wählen`,
  ];
}
