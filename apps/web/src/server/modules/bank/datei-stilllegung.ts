import { addDays } from "@haben/core";
import type { ParsedStatement } from "@haben/import";
import { formatDate } from "../../../lib/format.ts";
import { BankError } from "./bank-error.ts";
import { dateiVorAbruf } from "./datei-stichtag.ts";

/*
 * Datei für ein stillgelegtes Konto (#2899): Bis zum letzten Tag des Kontos nimmt es noch Umsätze an, etwa den letzten
 * Kontoauszug; was die Datei danach nennt, bleibt weg und steht in der Meldung.
 */

export type StilllegungAusgelassen = { anzahl: number; von: string; bis: string; closedOn: string };

/**
 * Der Teil der Datei bis zum letzten Tag des Kontos; null, wenn sie danach keinen Umsatz nennt. Der letzte Kontoauszug reicht
 * oft über den letzten Tag hinaus: Ohne spätere Umsätze bleibt er ganz, mit Zeitraum und Endsaldo.
 */
export function dateiBisStilllegung(original: ParsedStatement, closedOn: string) {
  if (!original.transactions.some((row) => row.bookingDate > closedOn)) return null;
  const teil = dateiVorAbruf(original, addDays(closedOn, 1));
  if (!teil) return null;
  const { anzahl, von, bis } = teil.abrufAusgelassen ?? {};
  return {
    statement: teil.statement,
    stilllegungAusgelassen: anzahl && von && bis ? ({ anzahl, von, bis, closedOn } satisfies StilllegungAusgelassen) : undefined,
  };
}

/** Ein Abruf kürzt nicht: Er liefert einen Zeitraum als Ganzes, also lehnt das stillgelegte Konto die Lieferung ab */
export function abrufNachStilllegungAblehnen(statement: ParsedStatement, account: { name: string; closedOn: string | null }) {
  const { closedOn } = account;
  if (closedOn && statement.transactions.some((row) => row.bookingDate > closedOn)) {
    throw new BankError(
      `${account.name} ist seit dem ${formatDate(closedOn)} stillgelegt und nimmt keine späteren Umsätze an. Nimm das Konto unter „Stillgelegte Konten“ wieder auf, wenn es weiterläuft.`,
    );
  }
}
