import type { Cents } from "./money.ts";
import { lastMonthOfPeriod, periodKey, type VatPeriod } from "./period.ts";

/** Ein abgelaufener Zeitraum ohne Abgabe. Zahlungen zählen nach seinem Ende und vor dem Ende des nächsten. */
export interface ZeitraumOhneAbgabe {
  /** Zahllast aus den Buchungen (Kz 83) */
  berechnet: Cents;
  /** An das Finanzamt gezahlt, ohne Bezug auf eine Voranmeldung. Erstattungen zählen nicht, zurückgegebene Lastschriften sind schon abgezogen */
  gezahlt: Cents;
}

/**
 * Woraus die offene Umsatzsteuer besteht: die Posten der abgegebenen Voranmeldungen und die abgelaufenen Zeiträume ohne
 * Abgabe. `berechnet` und `gezahlt` gehören zum zuletzt abgelaufenen.
 */
export interface ZahllastStand<T extends ZeitraumOhneAbgabe = ZeitraumOhneAbgabe> extends ZeitraumOhneAbgabe {
  /** Offener Betrag je abgegebener Voranmeldung, negativ bei einer Erstattung */
  posten: readonly { offen: Cents }[];
  /** Zuletzt abgelaufener Voranmeldungszeitraum */
  zeitraum: VatPeriod;
  /** Stand seiner Voranmeldung; null, solange es keine gibt */
  status: "draft" | "sent" | null;
  /** Monat, ab dem Voranmeldungen aus Haben kommen (JJJJ-MM) */
  voranmeldungenAb: string;
  /** Bei einer Berichtigung im Entwurf: was davon angemeldet ist und als Posten zählt oder schon erstattet wurde */
  angemeldet?: Cents;
  /** Zeiträume davor ohne Abgabe, älteste zuerst, etwa bei Dauerfristverlängerung */
  fruehere?: readonly T[];
}

const summe = (betraege: readonly Cents[]): Cents => betraege.reduce((s, b) => s + b, 0);

/** Was von den Schulden bleibt, wenn eine Zahlung sie der Reihe nach tilgt */
const tilge = (schulden: readonly Cents[], zahlung: Cents): Cents[] =>
  schulden.map((schuld, i) => Math.max(0, schuld - Math.max(0, zahlung - summe(schulden.slice(0, i)))));

/**
 * Was je Zeitraum offen bleibt. Eine Zahlung ohne Bezug tilgt die älteste Schuld zuerst (§ 225 Abs. 2 AO), aber nur
 * Zeiträume, die schon abgelaufen waren.
 */
const offenJeZeitraum = (zeitraeume: readonly ZeitraumOhneAbgabe[]): Cents[] =>
  zeitraeume.reduce<Cents[]>((schulden, { berechnet, gezahlt }) => tilge(schulden.concat(Math.max(0, berechnet)), gezahlt), []);

/**
 * Umsatzsteuer, die dem Finanzamt noch zusteht (`offen`): was von abgegebenen Voranmeldungen offen ist, dazu die
 * abgelaufenen Zeiträume ohne Abgabe nach den Buchungen. Der zuletzt abgelaufene zählt nicht, wenn er vor der ersten
 * Voranmeldung aus Haben endete (`vorStart`); bei einer Berichtigung im Entwurf nur, was dazukommt. Eine Erstattung mindert
 * sie nicht, denn das Geld ist noch nicht da. `zeitraumOffen` ist davon der zuletzt abgelaufene ohne Abgabe, `fruehereOffen`
 * sind die früheren, von denen noch etwas offen ist. Dieselbe Rechnung für die Übersicht und die Steuer-Rücklage (#1629).
 */
export function offeneZahllast<T extends ZeitraumOhneAbgabe>(stand: ZahllastStand<T>) {
  const { posten, zeitraum, status, voranmeldungenAb, berechnet, angemeldet = 0, gezahlt, fruehere = [] } = stand;
  const abgegeben = status === "sent";
  const vorStart = status === null && periodKey(lastMonthOfPeriod(zeitraum)) < voranmeldungenAb;
  const ausPosten = summe(posten.map((p) => Math.max(0, p.offen)));
  const ohneAbgabe = offenJeZeitraum([...fruehere, { berechnet: abgegeben || vorStart ? 0 : berechnet - angemeldet, gezahlt }]);
  return {
    abgegeben,
    vorStart,
    offen: ausPosten + summe(ohneAbgabe),
    zeitraumOffen: ohneAbgabe.at(-1)!,
    fruehereOffen: fruehere.filter((_, i) => ohneAbgabe[i]! > 0),
  };
}
