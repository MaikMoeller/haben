import { LEXWARE_REVERSE_CHARGE_PATTERN } from "@haben/core";
import { sql, type SQL } from "drizzle-orm";
import type { LegacyCategoryRow } from "../../db/schema.ts";

/*
 * Eingangsbelege aus Lexware Office mit einer § 13b-Kategorie oder „Innergemeinschaftlicher Erwerb“, zur Laufzeit aus den
 * gespeicherten Positionen (#2706). Lexware verlangt dort den Nettobetrag und rechnet die Steuer dazu, die du selbst schuldest
 * („Erfasse im Feld Betrag den Nettobetrag“, https://help.lexware.de/de-form/articles/548215, für den Erwerb 548213). In der
 * Sicherung steht die Position trotzdem wie ein Bruttobetrag mit ihrem Satz, und so ist sie gespeichert: zu wenig Netto, dazu
 * eine Vorsteuer, die der Lieferant nie berechnet hat.
 * Das Archiv ist nur anhängbar; hier gilt der ganze Betrag als Netto. Das Brutto bleibt, es ist der Zahlbetrag.
 */

const isReverseCharge = `category->>'name' ~* '${LEXWARE_REVERSE_CHARGE_PATTERN}'`;

/** Ob ein Beleg eine solche Position hat */
export function lexware13b(alias: string): string {
  return `(${alias}.source = 'lexoffice' and ${alias}.direction = 'ausgabe' and exists (select 1 from jsonb_array_elements(${alias}.categories) as category where ${isReverseCharge}))`;
}

/** Steuer der übrigen Positionen; § 13b und Erwerb tragen keine */
export function lexware13bTax(alias: string): string {
  return `(select coalesce(sum((category->>'tax')::bigint) filter (where not coalesce(${isReverseCharge}, false)), 0)::bigint from jsonb_array_elements(${alias}.categories) as category)`;
}

/** Positionen mit dem ganzen Betrag als Netto; der Satz bleibt, nach ihm rechnet sich die geschuldete Steuer */
function lexware13bCategories(alias: string): string {
  const net = `(category->>'net')::bigint + case when ${alias}.raw->>'taxType' = 'gross' then (category->>'tax')::bigint else 0 end`;
  return `(select jsonb_agg(case when ${isReverseCharge} then category || jsonb_build_object('net', ${net}, 'tax', 0) else category end order by position)
    from jsonb_array_elements(${alias}.categories) with ordinality as c(category, position))`;
}

/** Netto und Steuer je Satz; § 13b und Erwerb stehen ohne Steuer beim Satz 0 */
export function lexware13bTaxes(alias: string): string {
  return `(select jsonb_agg(jsonb_build_object('rate', rate, 'net', net, 'tax', tax) order by first) from (
    select case when ${isReverseCharge} then 0 else (category->>'rate')::int end as rate, sum((category->>'net')::bigint) as net,
      sum((category->>'tax')::bigint) as tax, min(position) as first
    from jsonb_array_elements(${lexware13bCategories(alias)}) with ordinality as c(category, position) group by 1) as rates)`;
}

/** Positionen (Kategorien) des Belegs, bei § 13b und Erwerb aus Lexware Office mit dem ganzen Betrag als Netto */
export function effectiveCategories(alias: string): SQL<LegacyCategoryRow[]> {
  return sql.raw(`case when ${lexware13b(alias)} then ${lexware13bCategories(alias)} else ${alias}.categories end`) as SQL<LegacyCategoryRow[]>;
}

/** Wie effectiveCategories, aber § 13b und Erwerb beim Satz 0, wie sie in lexware13bTaxes stehen */
export function lexware13bPositions(alias: string): string {
  return `(select jsonb_agg(case when ${isReverseCharge} then category || '{"rate": 0}'::jsonb else category end order by position)
    from jsonb_array_elements(${lexware13bCategories(alias)}) with ordinality as c(category, position))`;
}
