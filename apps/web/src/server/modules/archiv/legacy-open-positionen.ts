import { allocateSplitTax, satzIssues, type DocumentRateAmount, type ExpenseCategory } from "@haben/core";
import type { schema } from "../../db/index.ts";
import type { LegacyCategoryRow } from "../../db/schema.ts";
import type { Belegposition } from "../belege/index.ts";
import { categoryFor, hasUnsplitCategories } from "./legacy-kategorie.ts";
import { sevdeskExpenseCategories, sevdeskPositionAccountsOf, type SevdeskAccountCategories } from "./sevdesk-kategorie.ts";

/*
 * Positionen eines übernommenen Ausgabebelegs (#3629): je Position des alten Belegs ihre Kategorie, gleiche Kategorie im selben
 * Satz zusammengefasst. Maßgeblich bleiben Netto und Steuer je Satz (effectiveTaxes).
 */

type Line = { category: ExpenseCategory; taxRate: number; net: number; tax: number };

export type PositionedVoucher = Pick<typeof schema.lexofficeVouchers.$inferSelect, "source" | "raw" | "taxes"> & {
  /** effectivePositions */
  positions: LegacyCategoryRow[];
};

const sum = (values: readonly number[]) => values.reduce((s, v) => s + v, 0);

const largestOf = <T extends { net: number }>(lines: readonly T[]) =>
  lines.reduce<T | undefined>((best, line) => (best && Math.abs(best.net) >= Math.abs(line.net) ? best : line), undefined);

/** Einfuhrumsatzsteuer ist selbst die Steuer, also ein Betrag zu 0 % (einfuhrumsatzsteuerIssues); sonst bleibt es „Sonstiges“ (#4621) */
const categoryAt = (category: ExpenseCategory, taxRate: number, tax: number): ExpenseCategory =>
  category === "einfuhrumsatzsteuer" && (taxRate !== 0 || tax !== 0) ? "sonstiges" : category;

/** Positionen mit Betrag und ihrer Kategorie: bei sevDesk aus dem Buchungskonto, sonst nach categoryFor */
function categorizedLines(voucher: PositionedVoucher, known: SevdeskAccountCategories): Line[] {
  const fromAccounts = voucher.source === "sevdesk" ? sevdeskExpenseCategories(voucher.positions, sevdeskPositionAccountsOf(voucher.raw), known) : null;
  return voucher.positions
    .map((p, i) => ({ category: categoryAt(fromAccounts?.[i] ?? categoryFor(p, voucher.source), p.rate, p.tax), taxRate: p.rate, net: p.net, tax: p.tax }))
    .filter((line) => line.net !== 0 || line.tax !== 0);
}

/** Gleiche Kategorie im selben Satz als eine Zeile; hebt sich das Netto auf, fällt sie weg */
function mergedLines(lines: readonly Line[]): Line[] {
  const merged = new Map<string, Line>();
  for (const line of lines) {
    const key = `${line.category}|${line.taxRate}`;
    const known = merged.get(key);
    merged.set(key, known ? { ...known, net: known.net + line.net, tax: known.tax + line.tax } : line);
  }
  return [...merged.values()].filter((line) => line.net !== 0 || line.tax !== 0);
}

/**
 * Netto je Satz genau wie am Beleg: Die Quelle rundet je Position, der Beleg als Ganzes. Bis zu einem Cent je Position des Satzes
 * trägt den Unterschied seine größte Zeile; mehr ist keine Rundung und bleibt für satzIssues stehen. Bei sevDesk zählen alle
 * Positionen: Der Import legt den Rest des ganzen Belegs auf den größten Satz (taxesFromPositions).
 */
function withRoundingRest(merged: readonly Line[], { taxes, source }: PositionedVoucher, positions: readonly Line[]): Line[] {
  const rests = new Map(
    taxes.flatMap((t) => {
      const own = merged.filter((line) => line.taxRate === t.rate);
      const rest = t.net - sum(own.map((line) => line.net));
      return rest !== 0 && Math.abs(rest) <= positions.filter((p) => source === "sevdesk" || p.taxRate === t.rate).length
        ? [[largestOf(own), rest] as const]
        : [];
    }),
  );
  return merged.map((line) => ({ ...line, net: line.net + (rests.get(line) ?? 0) }));
}

/** Steuer je Zeile wie ausgewiesen, wenn sie zusammen die des Satzes ergibt; sonst nach Netto verteilt */
function withTax(lines: readonly Line[], amounts: DocumentRateAmount[]): Line[] {
  const allocated = allocateSplitTax([...lines], amounts);
  const stated = new Set(
    amounts.filter((a) => sum(lines.filter((line) => line.taxRate === a.taxRate).map((line) => line.tax)) === a.tax).map((a) => a.taxRate),
  );
  return lines.map((line, i) => (stated.has(line.taxRate) ? line : { ...line, tax: allocated[i]!.tax }));
}

const asPositions = (lines: readonly Line[]): Belegposition[] =>
  [...lines]
    .sort((a, b) => b.taxRate - a.taxRate)
    .map(({ category, taxRate, net, tax }, i) => ({ position: i + 1, category, ownAccountId: null, taxRate, net, tax, description: "", originalNet: null }));

/** Ohne Vorsteuerabzug ist Einfuhrumsatzsteuer „Sonstiges“, zusammengefasst mit dem, was dort im selben Satz schon steht (#4621) */
export const einfuhrAlsSonstiges = (positionen: readonly Belegposition[]): Belegposition[] =>
  asPositions(mergedLines(positionen.map((p) => ({ ...p, category: p.category === "einfuhrumsatzsteuer" ? "sonstiges" : (p.category as ExpenseCategory) }))));

/**
 * Warum die Kategorien der Positionen nicht gelten: `amounts` = ihre Beträge ergeben nicht Netto und Satz des Belegs, oder Plus und
 * Minus stehen im selben Satz; `unsplit` = mehrere Kategorien ohne Betrag je Kategorie.
 */
export type PositionsProblem = "amounts" | "unsplit" | null;

/**
 * Positionen für die Übernahme. Mit `problem` gilt überall die Kategorie der größten Position, statt Einfuhrumsatzsteuer
 * „Sonstiges“. Bei EÜR zöge das womöglich zu viel ab und wäre mit dem Übernehmen gesperrt; dort hält blockerFor den Beleg vorher an.
 */
export function takeoverPositions(voucher: PositionedVoucher, known: SevdeskAccountCategories): { positions: Belegposition[]; problem: PositionsProblem } {
  const amounts = voucher.taxes.map((t) => ({ taxRate: t.rate, net: t.net, tax: t.tax }));
  const lines = categorizedLines(voucher, known);
  const uniform = new Set(lines.map((line) => line.category)).size <= 1;
  const largest = largestOf(lines)?.category ?? "sonstiges";
  // Neben anderen Kategorien ist der Gesamtbetrag nicht die Einfuhrumsatzsteuer
  const category = largest === "einfuhrumsatzsteuer" && !uniform ? "sonstiges" : largest;
  const single = asPositions(amounts.map((a) => ({ ...a, category: categoryAt(category, a.taxRate, a.tax) })));
  if (hasUnsplitCategories(voucher)) return { positions: single, problem: "unsplit" };
  if (uniform) return { positions: single, problem: null };
  const merged = withRoundingRest(mergedLines(lines), voucher, lines);
  // Steuer ohne Netto ginge beim Verteilen nach Netto auf andere Kategorien über
  if (merged.some((line) => line.net === 0)) return { positions: single, problem: "amounts" };
  const taxed = withTax(merged, amounts);
  return satzIssues(taxed, amounts).length > 0 ? { positions: single, problem: "amounts" } : { positions: asPositions(taxed), problem: null };
}
