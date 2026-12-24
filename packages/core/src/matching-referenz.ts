import type { PaymentProvider } from "./matching-direkt.ts";
import type { Cents } from "./money.ts";

/*
 * Geldtransit über eine gemeinsame Referenz (#1949): Bank und Zahlungsdienstleister nennen zum selben Vorgang dieselbe
 * Kennung. Damit ist das Gegenstück eindeutig, auch bei vielen gleich hohen Zahlungen am selben Tag. Welche Kennung zählt,
 * steht je Anbieter in `REFERENZWEGE`; der Abgleich selbst ist für alle gleich.
 */

/** Ein Umsatz auf der Bank (`provider` leer) oder im Konto eines Zahlungsdienstleisters */
export interface ReferenzSeite {
  provider: PaymentProvider | null;
  amount: Cents;
  open: Cents;
  currency: string;
  purpose: string;
  bankReference?: string | null;
  endToEndId?: string | null;
}

type Angaben = Pick<ReferenzSeite, "purpose" | "bankReference" | "endToEndId">;

/** Eine Kennung, die auf beiden Seiten steht */
interface Referenzweg {
  /** Alle Kennungen dieser Art, die der Umsatz auf der Bank nennt */
  aufDerBank: (umsatz: Angaben) => string[];
  /** Die Kennung, die der Umsatz im Konto des Dienstleisters trägt */
  beimDienstleister: (umsatz: Angaben) => string | null | undefined;
}

/** EndToEndId im Verwendungszweck („EREF: 1234567890123“, „EREF+…“): alles bis zum nächsten Leerzeichen, geprüft wird danach die Form */
const EREF = /(?:^|\s)EREF[:+]\s?(\S+)/g;

/**
 * Die EndToEndId als gemeinsame Kennung. Auf der Bank steht sie in ihrem eigenen Feld, in der Referenz der Bank (DKB:
 * Kundenreferenz) oder hinter `EREF` im Verwendungszweck, je nachdem, was Auszug und Import liefern.
 */
const endToEndId = (form: RegExp): Referenzweg => ({
  aufDerBank: ({ endToEndId, bankReference, purpose }) =>
    [endToEndId, bankReference, ...Array.from(purpose.matchAll(EREF), (treffer) => treffer[1])].flatMap((kennung) =>
      kennung && form.test(kennung) ? [kennung] : [],
    ),
  beimDienstleister: (umsatz) => umsatz.endToEndId,
});

/**
 * PayPal nennt die Kennung in `bank_reference_id` (Quelle und Einschränkung: `PayPalTransaction` in `@haben/import`), nur Ziffern:
 * gesehen sind 13 bei Lastschriften und 17 bei Auszahlungen, verglichen mit dem Kontoauszug ist eine Lastschrift. Eine EndToEndId
 * hat höchstens 35 Zeichen.
 */
const REFERENZWEGE: Partial<Record<PaymentProvider, readonly Referenzweg[]>> = {
  paypal: [endToEndId(/^\d{10,35}$/)],
};

const wegeVon = (provider: PaymentProvider | null | undefined) => (provider && REFERENZWEGE[provider]) || [];

/** Ob Haben Umsätze dieses Anbieters über eine Referenz mit der Bank abgleicht */
export const mitReferenzabgleich = (provider: PaymentProvider | null | undefined): boolean => wegeVon(provider).length > 0;

/** Kennungen, die ein Umsatz auf der Bank für diesen Anbieter nennt, jede einmal */
export const bankKennungen = (provider: PaymentProvider | null | undefined, umsatz: Angaben): string[] => [
  ...new Set(wegeVon(provider).flatMap((weg) => weg.aufDerBank(umsatz))),
];

/**
 * Die Referenz, die zwei Umsätze zu den beiden Seiten eines Geldtransits macht, sonst `null`: einer auf der Bank, einer beim
 * Dienstleister, gleicher Betrag mit umgekehrtem Vorzeichen, gleiche Währung, beide ganz offen. Den Verwendungszweck schreibt
 * der Auftraggeber, deshalb genügt die Kennung allein nie.
 */
export function gemeinsameReferenz(a: ReferenzSeite, b: ReferenzSeite): string | null {
  const [bank, dienstleister] = a.provider ? [b, a] : [a, b];
  if (bank.provider || !dienstleister.provider) return null;
  if (bank.amount === 0 || bank.amount !== -dienstleister.amount || bank.currency !== dienstleister.currency) return null;
  if (bank.open !== bank.amount || dienstleister.open !== dienstleister.amount) return null;
  const weg = wegeVon(dienstleister.provider).find((w) => w.aufDerBank(bank).includes(w.beimDienstleister(dienstleister) ?? ""));
  return weg?.beimDienstleister(dienstleister) ?? null;
}

/** Das Gegenstück mit derselben Referenz; `null` ohne Treffer und bei mehreren, dann entscheidet die Referenz nichts */
export function gegenbuchungUeberReferenz<T extends ReferenzSeite>(
  umsatz: ReferenzSeite,
  kandidaten: readonly T[],
): { gegenbuchung: T; referenz: string } | null {
  const treffer = kandidaten.flatMap((gegenbuchung) => {
    const referenz = gemeinsameReferenz(umsatz, gegenbuchung);
    return referenz ? [{ gegenbuchung, referenz }] : [];
  });
  return treffer.length === 1 ? treffer[0]! : null;
}
