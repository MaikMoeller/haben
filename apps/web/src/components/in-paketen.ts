/** Höchstens so viele Einträge je Aufruf, wie die Server-Funktionen von „Alle eindeutigen übernehmen“ annehmen (`EINDEUTIGE` in server/functions/inbox.ts) */
export const JE_AUFRUF = 200;

/**
 * Teilt viele Einträge auf Aufrufe zu höchstens `groesse` auf, nacheinander, und hängt die Ergebnisse in der Reihenfolge
 * aneinander. `nachPaket` bekommt jedes fertige Paket, auch wenn ein späteres scheitert; mit false hält der Lauf an.
 */
export async function inPaketen<E, T>(
  eintraege: readonly E[],
  aufruf: (teil: E[]) => Promise<T[]>,
  groesse = JE_AUFRUF,
  nachPaket: (teil: T[]) => boolean = () => true,
): Promise<T[]> {
  const pakete = Array.from({ length: Math.ceil(eintraege.length / groesse) }, (_, n) => eintraege.slice(n * groesse, (n + 1) * groesse));
  const ergebnis: T[] = [];
  for (const paket of pakete) {
    const teil = await aufruf(paket);
    ergebnis.push(...teil);
    if (!nachPaket(teil)) break;
  }
  return ergebnis;
}
