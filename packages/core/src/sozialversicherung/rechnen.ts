import type { BasisPoints, Cents } from "../money.ts";

/**
 * Rechenschritte mit ganzen Zahlen (`bigint`), ohne Gleitkomma. § 1 Abs. 2 BVV
 * (https://www.gesetze-im-internet.de/beitrvv/__1.html): „Die Rechengänge werden ohne Rundung der einzelnen
 * Zwischenergebnisse durchgeführt. Das Gesamtergebnis wird auf zwei Dezimalstellen berechnet; die zweite
 * Dezimalstelle wird um 1 erhöht, wenn sich in der dritten Dezimalstelle eine der Zahlen 5 bis 9 ergibt.“
 */

/** Beitrag auf die Bemessungsgrundlage, kaufmännisch auf Cent gerundet (§ 1 Abs. 2 BVV). */
export function beitrag(basis: Cents, satz: BasisPoints): Cents {
  return Number((BigInt(basis) * BigInt(satz) + 5000n) / 10_000n);
}
