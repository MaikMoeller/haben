import { buchungstagBeleg, kalenderjahr } from "@haben/core";
import type { Db, Tx } from "../../db/index.ts";
import { datumGesperrt } from "../buchhaltung/index.ts";

/*
 * Tag, an dem Haben einen Eingangsbeleg bucht, und damit der Zeitraum der Voranmeldung, in dem seine Steuer landet. Eine
 * Stelle für beides: der Beleg beim Buchen (belege/belegbuchung.ts) und die Sperre der Voranmeldung für wartende Belege
 * (wartende-belege.ts) rechnen damit gleich, auch beim Rückfall aufs Belegdatum.
 */

/** Was der Buchungstag vom Beleg braucht; `gross` bei einem wartenden Beleg aus den Originalbeträgen, solange der Kurs fehlt */
export interface BelegTagAngaben {
  documentDate: string | null;
  serviceFrom: string | null;
  serviceTo: string | null;
  reverseCharge: Parameters<typeof buchungstagBeleg>[0]["reverseCharge"];
  teilleistungen13b: Parameters<typeof buchungstagBeleg>[0]["teilleistungen13b"];
  gross: number;
  payment: "bank" | "kasse" | "privat";
  supplierContactId: string | null;
}

/**
 * Mit DATEV-Personenkonten (ab dem Jahr des Belegdatums) stünden Beleg und Zahlung auf Verbindlichkeiten; ohne Lieferanten
 * aus den Kontakten lehnt der Export solche Buchungen ab (docs/auswertungen.md, „Fehlt der Kontakt, kein Stapel“). Dann
 * bleibt es bei der einen Buchung zum Belegdatum wie vor #2147.
 */
export function ohneKreditor(
  doc: Pick<BelegTagAngaben, "payment" | "supplierContactId" | "documentDate">,
  company: { datevPersonenkontenAb: number | null },
): boolean {
  const ab = company.datevPersonenkontenAb;
  return doc.payment !== "bank" && !doc.supplierContactId && ab !== null && kalenderjahr(doc.documentDate!) >= ab;
}

/**
 * Wunschtag der Buchung: der Tag, an dem die Steuer entsteht (buchungstagBeleg: § 13b nach der Leistung, #2137, Erwerb
 * mit der Rechnung, spätestens im Monat nach der Lieferung, #2139). Bar oder privat bezahlt bucht der Aufrufer die
 * Zahlung dann getrennt zum Belegdatum (belegzahlung.ts, #2147), damit Kassenbuch und EÜR (Abfluss, § 11 Abs. 2 EStG)
 * beim Tag der Zahlung bleiben. Eine Gutschrift berichtigt im Zeitraum der Änderung (§ 17 Abs. 1 UStG), also beim
 * Belegdatum. Lässt sich am Wunschtag nicht buchen (datumGesperrt), nimmt der Aufrufer das Belegdatum.
 */
export function belegBuchungstag(doc: BelegTagAngaben): string {
  const belegdatum = doc.documentDate!;
  if (doc.gross < 0) return belegdatum;
  return buchungstagBeleg({
    belegdatum,
    leistungVon: doc.serviceFrom,
    leistungBis: doc.serviceTo,
    reverseCharge: doc.reverseCharge,
    teilleistungen13b: doc.teilleistungen13b,
  });
}

/**
 * Tag der Buchung: bei § 13b und Erwerb der Tag, an dem die Steuer entsteht (#2137, #2139), wenn sich an ihm buchen lässt,
 * sonst das Belegdatum; ohne Kreditor bei DATEV-Personenkonten ebenso das Belegdatum (#2147). Ohne Belegdatum null.
 */
export async function belegBuchungstagIn(
  q: Db | Tx,
  doc: BelegTagAngaben,
  firma: { kontenrahmen: "SKR03" | "SKR04"; datevPersonenkontenAb: number | null; wirtschaftsjahrBeginn: number },
): Promise<string | null> {
  const wunschtag = doc.documentDate ? belegBuchungstag(doc) : null;
  return wunschtag && wunschtag !== doc.documentDate && (ohneKreditor(doc, firma) || (await datumGesperrt(q, firma, wunschtag))) ? doc.documentDate : wunschtag;
}
