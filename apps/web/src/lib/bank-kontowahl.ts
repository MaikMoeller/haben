/*
 * Welche Konten die Bankseite zeigt (#3755), für die Übersicht und den Wechsel des Umsatzes gleich: Ein Konto oder „alle“ in
 * der Adresse geht vor. Ohne gilt das Standardkonto, ohne eines „Alle Konten“. Mit nur einem Konto zeigt die Seite dieses.
 */

export function kontowahl<K extends { id: string; openByDefault: boolean }>(
  accounts: readonly K[],
  /** Aus der Adresse: ein Konto, „alle“ oder nichts */
  konto: string | undefined,
  /** Konto des Umsatzes aus der Adresse */
  umsatzKonto?: string,
): { shown: K[]; allAccounts: boolean; adresseAlle: boolean } {
  const eines = (account: K | undefined) => ({ shown: account ? [account] : [], allAccounts: false, adresseAlle: false });
  const alle = { shown: [...accounts], allAccounts: true, adresseAlle: false };
  if (accounts.length < 2) return eines(accounts[0]);
  if (konto === "alle") return alle;
  const gewaehlt = accounts.find((a) => a.id === konto);
  if (gewaehlt) return eines(gewaehlt);
  const standard = accounts.find((a) => a.openByDefault);
  if (!standard) return alle;
  // Ein Link auf einen Umsatz eines anderen Kontos soll ihn zeigen, nicht das Standardkonto ohne ihn
  if (umsatzKonto && umsatzKonto !== standard.id) return { ...alle, adresseAlle: konto === undefined };
  return eines(standard);
}
