import {
  type AccountPurpose,
  type Rechtsform,
  aufKontoAngeboten,
  direktBuchungenFuerKonto,
  directBookingLabel,
  direktKategorienFuerKonto,
  kategorienMitKonto,
} from "@haben/core";
import { auszugZumUmsatz, klaerungView, neutralizationView, type transactionDetail, vonHand } from "../modules/bank/index.ts";
import { ownAccountsOverview } from "../modules/eigene-konten/index.ts";
import { loadCompany } from "../modules/stammdaten/index.ts";
import { storePayoutView } from "../modules/stores/index.ts";

/*
 * Auswahl für den Zuordnungsdialog im Bankabgleich: die Kategorien, die ohne Beleg gehen (#324), mit der Nummer
 * ihres Sachkontos, und die eigenen Aufwandskonten der Firma (#270). Gefiltert wird am Feld, nicht hier.
 */
export async function zuordnungAuswahl(zweck: AccountPurpose | null) {
  const { kontenrahmen } = await loadCompany();
  return {
    kategorien: kategorienMitKonto(direktKategorienFuerKonto(zweck), kontenrahmen),
    ownAccounts: (await ownAccountsOverview()).accounts,
  };
}

/** Dieselben Details und kontobezogenen Buchungsarten beim ersten Laden und beim Wechsel des Umsatzes. */
export async function umsatzZuordnung(detail: Awaited<ReturnType<typeof transactionDetail>>, zweck: AccountPurpose, rechtsform: Rechtsform) {
  return {
    detail: detail
      ? {
          ...detail,
          neutralization: await neutralizationView(detail.transaction.id),
          storePayout: detail.duplicateReviews.every((review) => review.decision === "distinct") ? await storePayoutView(detail.transaction.id) : null,
          /** Bezug zu einem Umsatz aus der Klärung eines Konflikts im Abruf (#306) */
          klaerung: await klaerungView(detail.transaction.id),
          /** Von Hand eingetragen (#1867): Fundstelle und Storno */
          vonHand: await vonHand(detail.transaction.id),
          /** Kontoauszug als Datei, auf dem der Umsatz steht (#2546) */
          auszug: await auszugZumUmsatz(detail.transaction.id),
        }
      : null,
    // Auf einem privaten Konto entfallen vier Angebote (#873)
    directKinds: direktBuchungenFuerKonto(rechtsform, zweck).map((value) => ({ value, label: directBookingLabel(value, rechtsform) })),
    ueberzahlungAngeboten: aufKontoAngeboten("ueberzahlung", zweck),
    ...(await zuordnungAuswahl(zweck)),
  };
}
