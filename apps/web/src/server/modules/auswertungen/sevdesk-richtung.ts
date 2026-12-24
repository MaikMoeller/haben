import { SEV_HEAD_RATES, SEV_TEMPORARY_HEAD_RATES } from "@haben/import";
import { sql, type SQL } from "drizzle-orm";
import type { LegacyCategoryRow, LegacyTaxRow } from "../../db/schema.ts";
import { accountingTypeExpense } from "./altbestand-kontoart.ts";
import { lexware13b, lexware13bPositions, lexware13bTax, lexware13bTaxes } from "./lexware-13b.ts";

/*
 * Richtung und Belegart von sevDesk-Belegen, zur Laufzeit aus der gespeicherten API-Antwort. Frühere Abrufe haben C als
 * Einnahme gespeichert; das Archiv ist nur anhängbar. Die OpenAPI nennt nur „credit (C) or debit (D)“; belegt ist die
 * Bedeutung mit echten Antworten (#472): C trägt Aufwandskonten, D Erlöse und Erstattungen. Beträge und Steuern gelten für
 * alle Quellen; bei Lexware Office kommt § 13b dazu (lexware-13b.ts).
 */

function sevdeskVoucher(alias: string) {
  return {
    isVoucher: `${alias}.source = 'sevdesk' and ${alias}.lexoffice_id like 'voucher/%'`,
    income: `upper(coalesce(${alias}.raw->>'creditDebit', 'C')) = 'D'`,
  };
}

/**
 * Honorar und Provision bucht sevDesk im Soll eines Aufwandskontos mit Vorsteuer, belegt am DATEV-Export (#472), ebenso
 * eine Gutschrift auf ein Buchungskonto, das ein Aufwandskonto ist (altbestand-kontoart.ts). Der Abruf speichert jede
 * Gutschrift als negative Einnahme; die Zeile bleibt, Richtung und Vorzeichen folgen zur Laufzeit.
 */
const EXPENSE_CREDIT_NOTE_CATEGORIES = ["ROYALTY_ASSIGNED", "ROYALTY_UNASSIGNED", "PROVISION"];

export function expenseCreditNote(alias: string): string {
  const categories = EXPENSE_CREDIT_NOTE_CATEGORIES.map((c) => `'${c}'`).join(", ");
  return `((${alias}.source = 'sevdesk' and ${alias}.lexoffice_id like 'creditnote/%' and upper(coalesce(${alias}.raw->>'bookingCategory', '')) in (${categories})) or ${accountingTypeExpense(alias)})`;
}

/** Netto, Steuer oder Brutto mit dem Vorzeichen, das zur effektiven Richtung gehört; § 13b aus Lexware Office ohne Steuer (lexware-13b.ts) */
export function effectiveAmount(alias: string, column: "net" | "tax" | "gross"): SQL<number> {
  const tax = lexware13bTax(alias);
  const lexware = column === "gross" ? "" : `when ${lexware13b(alias)} then ${column === "tax" ? tax : `${alias}.gross - ${tax}`}`;
  // bigint kommt als Text aus dem Treiber; die App rechnet mit Zahlen (bis 2^53, #2587)
  return sql.raw(`case when ${expenseCreditNote(alias)} then -${alias}.${column} ${lexware} else ${alias}.${column} end`).mapWith(Number) as SQL<number>;
}

export function effectiveDirection(alias: string): SQL<"einnahme" | "ausgabe"> {
  const { isVoucher, income } = sevdeskVoucher(alias);
  return sql.raw(
    `case when ${expenseCreditNote(alias)} then 'ausgabe' when ${isVoucher} then case when ${income} then 'einnahme' else 'ausgabe' end else ${alias}.direction end`,
  ) as SQL<"einnahme" | "ausgabe">;
}

export function effectiveType(alias: string): SQL<string> {
  const { isVoucher, income } = sevdeskVoucher(alias);
  const kind = (prefix: string) => `case when ${alias}.gross < 0 then '${prefix}creditnote' else '${prefix}invoice' end`;
  return sql.raw(
    `case when ${expenseCreditNote(alias)} then 'purchasecreditnote' when ${isVoucher} then case when ${income} then ${kind("sales")} else ${kind("purchase")} end else ${alias}.type end`,
  ) as SQL<string>;
}

/**
 * sevDesk lässt `supplierName` bei den meisten Belegen leer (#472). Dann gilt der Name beim Speichern des Belegs: Er ändert
 * sich nicht, wenn der Kontakt später umbenannt wird. Erst ohne ihn der verknüpfte Kontakt.
 */
export function effectiveContactName(alias: string): SQL<string> {
  return sql.raw(
    `case when ${alias}.source = 'sevdesk' and ${alias}.contact_name = '' then coalesce(nullif(btrim(${alias}.raw->>'supplierNameAtSave'), ''), (select c.name from contacts c where c.id = ${alias}.contact_id), '') else ${alias}.contact_name end`,
  ) as SQL<string>;
}

/**
 * Trinkgeld eines Ausgabebelegs in Cent mit dem Vorzeichen des Belegs, sonst 0. Nur solange die gespeicherten Kategorien
 * genau den Positionen entsprechen: Seit #3637 steht das Trinkgeld als weitere Kategorie dahinter und ist schon aufgeteilt.
 * Trinkgeld an das Personal ist kein Entgelt, an den Unternehmer selbst schon; Einnahmen bleiben deshalb (Abschn. 10.1 Abs. 5 UStAE).
 */
function tipOutsideCategories(alias: string): string {
  const { isVoucher, income } = sevdeskVoucher(alias);
  const positions = `${alias}.raw->'positions'`;
  const count = `case when jsonb_typeof(${positions}) = 'array' then jsonb_array_length(${positions}) else 0 end`;
  const tip = `btrim(${alias}.raw->>'tip')`;
  return `(case when ${isVoucher} and not ${income} and ${tip} ~ '^-?[0-9]{1,14}([.,][0-9]+)?$' and jsonb_array_length(${alias}.categories) > 0
      and jsonb_array_length(${alias}.categories) = ${count}
    then round(abs(replace(${tip}, ',', '.')::numeric) * 100)::bigint * case when ${alias}.gross < 0 then -1 else 1 end else 0 end)`;
}

/**
 * Netto und Steuer je Satz mit dem Trinkgeld als Teil mit 0 %, wie mapSevVoucher mit taxesFromPositions in @haben/import:
 * Der Rest zum Kopf geht beim Netto an den größten Satz, danach bei der Steuer an den dann größten mit Steuer.
 */
function taxesWithTip(alias: string, tip: string): string {
  const net = "sum((c.category->>'net')::bigint)";
  const tax = "sum((c.category->>'tax')::bigint)";
  const byRate = `select (c.category->>'rate')::int as rate, min(c.position) as first, ${net} as net, ${tax} as tax, sum(${net}) over () as total_net, sum(${tax}) over () as total_tax,
      row_number() over (order by abs(${net}) desc, min(c.position)) as place
    from jsonb_array_elements(${alias}.categories || jsonb_build_object('rate', 0, 'net', ${tip}, 'tax', 0)) with ordinality as c(category, position) group by 1`;
  const withNetRest = `select rate, first, tax, total_tax, net + case when place = 1 then ${alias}.net - total_net else 0 end as net from (${byRate}) by_rate`;
  const ranked = `select *, row_number() over (order by rate = 0, abs(net) desc, first) as place from (${withNetRest}) with_net_rest`;
  return `(select jsonb_agg(jsonb_build_object('rate', rate, 'net', net, 'tax', tax + case when place = 1 then ${alias}.tax - total_tax else 0 end) order by first)
    from (${ranked}) ranked)`;
}

/**
 * Steuersätze eines Belegs. Zwei Stände früherer Abrufe rechnet Haben zur Laufzeit nach: Eine Rechnung ohne Positionen hat
 * Satz 0 gespeichert, obwohl der Kopf Steuer nennt (#472); das Trinkgeld steckt im Netto des größten Satzes (#3629).
 * Satz aus dem Kopf wie rateFromHead in @haben/import; `bigint`, weil Netto mal Satz über den Bereich von integer hinausgeht.
 */
export function effectiveTaxes(alias: string): SQL<LegacyTaxRow[]> {
  const distance = `abs(${alias}.net::bigint * head.rate - ${alias}.tax::bigint * 10000)`;
  const fromHead = `(select jsonb_build_array(jsonb_build_object('rate', head.rate, 'net', ${alias}.net, 'tax', ${alias}.tax))
    from unnest(array[${SEV_HEAD_RATES.join(",")}]) with ordinality as head(rate, position)
    where ${distance} <= 10000 order by head.rate = any(array[${SEV_TEMPORARY_HEAD_RATES.join(",")}]), ${distance}, head.position limit 1)`;
  const withoutPositions = `${alias}.source = 'sevdesk' and ${alias}.tax <> 0 and (${alias}.raw->'positions' is null or ${alias}.raw->'positions' = '[]'::jsonb)
    and jsonb_array_length(${alias}.taxes) = 1 and (${alias}.taxes->0->>'rate')::int = 0`;
  const taxes = `case when ${withoutPositions} then coalesce(${fromHead}, ${alias}.taxes) else ${alias}.taxes end`;
  const mirrored = `(select coalesce(jsonb_agg(jsonb_build_object('rate', (row->>'rate')::int, 'net', -(row->>'net')::bigint, 'tax', -(row->>'tax')::bigint)), '[]'::jsonb) from jsonb_array_elements(${taxes}) as row)`;
  const tip = tipOutsideCategories(alias);
  return sql.raw(`case when ${expenseCreditNote(alias)} then ${mirrored} when ${lexware13b(alias)} then ${lexware13bTaxes(alias)}
    when ${tip} <> 0 then ${taxesWithTip(alias, tip)} else ${taxes} end`) as SQL<LegacyTaxRow[]>;
}

/**
 * Kategorien je Position so, dass sie zu effectiveTaxes gehören: mit dessen Vorzeichen, § 13b aus Lexware Office beim Satz 0 und
 * dem Trinkgeld früherer Abrufe als weiterer Kategorie auf dem Konto der größten Position, wie tipCategory in @haben/import.
 */
export function effectivePositions(alias: string): SQL<LegacyCategoryRow[]> {
  const categories = `${alias}.categories`;
  const elements = `jsonb_array_elements(${categories}) with ordinality as c(category, position)`;
  const mirrored = `(select coalesce(jsonb_agg(category || jsonb_build_object('net', -(category->>'net')::bigint, 'tax', -(category->>'tax')::bigint) order by position), '[]'::jsonb) from ${elements})`;
  const main = `(select category->>'categoryId' from ${elements} order by abs((category->>'net')::bigint) desc, position limit 1)`;
  const tip = tipOutsideCategories(alias);
  return sql.raw(`case when ${expenseCreditNote(alias)} then ${mirrored} when ${lexware13b(alias)} then ${lexware13bPositions(alias)}
    when ${tip} <> 0 then ${categories} || jsonb_build_object('categoryId', ${main}, 'name', '', 'rate', 0, 'net', ${tip}, 'tax', 0)
    else ${categories} end`) as SQL<LegacyCategoryRow[]>;
}
