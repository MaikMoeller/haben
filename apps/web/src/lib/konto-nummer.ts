import {
  ACCOUNTS,
  bareinnahmePosting,
  type BareinnahmeAngabe,
  type Darlehen,
  DARLEHEN_TEIL_KEYS,
  type DarlehenTeil,
  darlehenPosting,
  type DirectBooking,
  directPosting,
  fixedRate,
  type Kontenrahmen,
  type Rechtsform,
  revenueAccount,
  type SelfAssessedTax,
  type Steuerangabe,
  steuerKontierung,
  TAX_TREATMENTS,
  type TaxTreatment,
  type WirtschaftsjahrEinstellung,
} from "@haben/core";

/*
 * Kontonummern für Auswahllisten, die mit der Wahl ein Konto festlegen (#4566). Sie kommen aus derselben Buchungslogik wie
 * die spätere Buchung, nicht aus einer zweiten Tabelle.
 */

/** „Darlehen Hausbank (3150)“: Name zuerst, wie `kategorieMitKonto`; ohne Konto nur der Name */
export const mitNummer = (text: string, konto: string | null | undefined): string => (konto ? `${text} (${konto})` : text);

/** Erlöskonto einer Steuerbehandlung; null, wo erst der Steuersatz es festlegt („Regulär“) */
export function behandlungKonto(kontenrahmen: Kontenrahmen, treatment: TaxTreatment, assetDisposal: boolean): string | null {
  const satz = fixedRate(treatment);
  return satz === null ? null : revenueAccount(kontenrahmen, treatment, satz, assetDisposal);
}

/** Kurzer Name der Behandlung mit ihrem Konto; ohne Kontenrahmen nur der Name */
export const behandlungText = (kontenrahmen: Kontenrahmen | null, treatment: TaxTreatment, assetDisposal = false): string =>
  mitNummer(TAX_TREATMENTS[treatment].kurz, kontenrahmen && behandlungKonto(kontenrahmen, treatment, assetDisposal));

/**
 * Steuerkonten einer Leistung nach § 13b UStG in Worten: geschuldete Steuer und Vorsteuer daraus, ohne Abzug nur die Steuer.
 * null bei ausgewiesener Steuer und beim Erwerb aus der EU: Dort legt erst der Steuersatz das Konto fest.
 */
export function eingangSteuerKonten(kontenrahmen: Kontenrahmen, art: SelfAssessedTax | null, ohneAbzug: boolean): string | null {
  if (art === null || art === "ig_erwerb") return null;
  const { ustRc, vorsteuerRc } = ACCOUNTS[kontenrahmen];
  return ohneAbzug ? `Umsatzsteuer ${ustRc}` : `Umsatzsteuer ${ustRc}, Vorsteuer ${vorsteuerRc}`;
}

/** Gegenkonto einer Buchungsart je Richtung: „Privat“ ist Entnahme oder Einlage, in einer Aufteilung je Teil */
export function buchungsartKonten(art: DirectBooking, kontenrahmen: Kontenrahmen, rechtsform: Rechtsform): { eingang: string; ausgang: string } {
  const gegenkonto = (amount: 1 | -1) => directPosting(art, amount, kontenrahmen, rechtsform)[1]!.account;
  return { eingang: gegenkonto(1), ausgang: gegenkonto(-1) };
}

/** Erlöskonto einer Bareinnahme ohne Rechnung */
export const bareinnahmeKonto = (kontenrahmen: Kontenrahmen, angabe: BareinnahmeAngabe): string => bareinnahmePosting(angabe, 10_000, kontenrahmen)[1]!.account;

/** Betrag (Ausgang negativ) und Tag des Umsatzes: Danach unterscheiden sich Nachzahlung und Erstattung, laufendes Jahr und Vorjahre */
export interface Steuerzahlung {
  amount: number;
  bookingDate: string;
}

/**
 * Gegenkonto einer Steuerzahlung; null, wo Haben die Angabe nicht bucht (Umsatzsteuer des laufenden Jahres, Steuern des
 * Inhabers auf einem privaten Konto) und wo zuerst eine Rückstellung verbraucht wird, deren Rest erst beim Buchen feststeht
 */
export function steuerzahlungKonto(
  kontenrahmen: Kontenrahmen,
  rechtsform: Rechtsform,
  wirtschaftsjahr: WirtschaftsjahrEinstellung,
  angabe: Steuerangabe,
  zahlung: Steuerzahlung,
  privatesKonto = false,
): string | null {
  const kontierung = steuerKontierung(angabe, zahlung.amount, zahlung.bookingDate, kontenrahmen, rechtsform, privatesKonto, wirtschaftsjahr);
  return kontierung.ok && !kontierung.rueckstellung ? kontierung.konto : null;
}

/** Konto je Teil einer Darlehensrate; `zinskonto`: Nummer des eigenen Zinskontos am Darlehen */
export const darlehenTeile = (darlehen: Darlehen, kontenrahmen: Kontenrahmen, zinskonto?: string): Record<DarlehenTeil, string> =>
  Object.fromEntries(
    DARLEHEN_TEIL_KEYS.map((teil) => [teil, (teil === "zins" && zinskonto) || darlehenPosting(darlehen, teil, 100, kontenrahmen)[1]!.account]),
  ) as Record<DarlehenTeil, string>;
