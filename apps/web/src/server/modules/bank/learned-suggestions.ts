// Vorschläge ohne Rechnung aus früheren Zuordnungen derselben Gegenpartei

import {
  aufRechtsformAngeboten,
  direktMitKostenstelle,
  learnedDirectBooking,
  type DirectSuggestion,
  type GelernteKostenstellen,
  type LearnedBooking,
  type DirektKategorie,
  type Kontenrahmen,
  kalenderjahr,
  sphaerenAktiv,
  sphaerenEinnahmeFehler,
  zinsPrivatElternDerBuchung,
} from "@haben/core";
import { sql, type SQL } from "drizzle-orm";
import { db } from "../../db/index.ts";
import { kleinunternehmerHistory, lastDayOfMonth, loadCompany } from "../stammdaten/index.ts";

/** Gleichartige Buchungen einer Gegenpartei, über alle Bankkonten gezählt; ihre Kostenstellen stehen je Bankkonto (#4522) */
type Gleichartige = { value: LearnedBooking; count: number; last: string; kosten: Map<string, GelernteKostenstellen> };
type History = Map<string, { kinds: Gleichartige[]; total: number }>;

type KostenZeile = Record<"kost1_ids" | "kost2_ids", string[] | null> & Record<"kost1_ohne" | "kost2_ohne", boolean | null>;

/** Kostenstellen einer Art; mit Sphären (#3325) zählt eine Buchung ohne KOST1 nicht, sie stammt aus der Zeit davor */
function gelernteKosten(r: KostenZeile, sphaeren: boolean): GelernteKostenstellen | null {
  const kost1 = r.kost1_ids && [...r.kost1_ids, ...(r.kost1_ohne && !sphaeren ? [null] : [])];
  const kost2 = r.kost2_ids && [...r.kost2_ids, ...(r.kost2_ohne ? [null] : [])];
  return kost1 || kost2 ? { ...(kost1 && { kost1 }), ...(kost2 && { kost2 }) } : null;
}

/** Zählt die Buchungen eines Bankkontos zu den gleichartigen der übrigen */
function mitBankkonto(
  kinds: Gleichartige[],
  value: LearnedBooking,
  { bank_account_id: konto, count, last }: { bank_account_id: string; count: string; last: string },
  kosten: GelernteKostenstellen | null,
): Gleichartige[] {
  const gleich = (k: Gleichartige) => JSON.stringify(k.value) === JSON.stringify(value);
  const bisher = kinds.find(gleich);
  const zusammen = {
    value,
    count: (bisher?.count ?? 0) + Number(count),
    last: bisher && bisher.last > last ? bisher.last : last,
    kosten: new Map([...(bisher?.kosten ?? []), ...(kosten ? [[konto, kosten] as const] : [])]),
  };
  return bisher ? kinds.map((k) => (k === bisher ? zusammen : k)) : [...kinds, zusammen];
}

/**
 * Frühere Zuordnungen je Gegenpartei, Richtung und Art, ohne aufgehobene; bei „Direkt buchen“ auf eine Kategorie je
 * Kategorie und Steuersatz. Schlüssel ist „IBAN bzw. Name|Vorzeichen“ (siehe historyKey); total zählt die Umsätze, nicht
 * die Zuordnungen, damit ein aufgeteilter Umsatz einmal zählt. Jedes Bankkonto ergibt eigene Zeilen, sonst gälte die Vorgabe
 * des einen Kontos über das Gelernte auch für ein anderes mit eigener Vorgabe.
 */
async function allocationHistory(by: "iban" | "name", keys: string[], kontenrahmen: Kontenrahmen, sphaeren: boolean): Promise<History> {
  const result: History = new Map();
  if (keys.length === 0) return result;
  const key = by === "iban" ? sql`upper(replace(t.counterparty_iban, ' ', ''))` : sql`lower(btrim(t.counterparty_name))`;
  // Auch ohne Kostenstelle gebucht, seit es die gewählte gibt; vorher ließ sie sich nicht wählen (#4522)
  const auchOhne = (code: SQL, angelegt: SQL) => sql`max(h.created_at) filter (where ${code} is null) >= min(${angelegt})`;
  // Eine Art zählt nur mit dem Vorzeichen des Umsatzes: Die von einer Auszahlung abgezogene Gebühr (Teil mit umgekehrtem
  // Vorzeichen) macht aus der Auszahlung keinen Eingang „Gebühren“. total zählt die berücksichtigten Umsätze der Gegenpartei
  // in der Richtung; Regelbuchungen sind ausgeschlossen (#4497).
  const rows = await db.execute<
    {
      key: string;
      bank_account_id: string;
      kind: string;
      category: string | null;
      tax_rate: number | null;
      own_account_id: string | null;
      own_account: string | null;
      own_account_name: string | null;
      own_parent_category: string | null;
      own_kontenrahmen: string | null;
      own_archived_at: string | null;
      count: string;
      last: string;
      total: string;
    } & KostenZeile
  >(sql`
    with h as (
      select ${key} || '|' || sign(t.amount)::int as key, t.bank_account_id, a.kind, a.category, a.tax_rate, a.own_account_id,
             oa.account as own_account, oa.name as own_account_name, oa.parent_category as own_parent_category,
             oa.kontenrahmen as own_kontenrahmen,
             oa.archived_at::text as own_archived_at, t.id, t.booking_date, a.created_at,
             k.kost1, k1.id as kost1_id, k1.created_at as kost1_angelegt, k.kost2, k2.id as kost2_id, k2.created_at as kost2_angelegt,
             sign(a.amount) = sign(t.amount) as same
        from allocations a join bank_transactions t on t.id = a.transaction_id
        left join own_accounts oa on oa.id = a.own_account_id
        -- Alle Zeilen einer Direktbuchung mit Kostenstelle tragen dieselbe; ohne angelegte Kostenstellen bleibt das Journal ungelesen
        left join lateral (
          select max(l.kost1) as kost1, max(l.kost2) as kost2
            from journal_entries e join journal_lines l on l.entry_id = e.id
           where e.source_type = 'allocation' and e.source_id = a.id and exists (select 1 from cost_centers)
        ) k on true
        left join cost_centers k1 on k1.dimension = 'kost1' and k1.code = k.kost1 and k1.archived_at is null
          ${sphaeren ? sql`and k1.sphaere is not null` : sql``}
        left join cost_centers k2 on k2.dimension = 'kost2' and k2.code = k.kost2 and k2.archived_at is null
       where a.reverses_id is null
         and a.from_rule is not true
         and not exists (select 1 from allocations r where r.reverses_id = a.id)
         and ${key} in ${keys}
    ),
    totals as (select key, count(distinct id) as total from h group by key)
    select h.key, h.bank_account_id, h.kind, h.category, h.tax_rate, h.own_account_id, h.own_account, h.own_account_name,
           h.own_parent_category, h.own_kontenrahmen, h.own_archived_at,
           array_agg(distinct h.kost1_id::text) filter (where h.kost1_id is not null) as kost1_ids, ${auchOhne(sql`h.kost1`, sql`h.kost1_angelegt`)} as kost1_ohne,
           array_agg(distinct h.kost2_id::text) filter (where h.kost2_id is not null) as kost2_ids, ${auchOhne(sql`h.kost2`, sql`h.kost2_angelegt`)} as kost2_ohne,
           count(distinct h.id) as count, max(h.booking_date)::text as last, totals.total
      from h join totals on totals.key = h.key
     where h.same
     group by h.key, h.bank_account_id, h.kind, h.category, h.tax_rate, h.own_account_id, h.own_account, h.own_account_name,
              h.own_parent_category, h.own_kontenrahmen, h.own_archived_at, totals.total
     order by h.kind, h.category, h.tax_rate`);
  for (const r of rows) {
    const entry = result.get(r.key) ?? { kinds: [], total: Number(r.total) };
    // Ein eigenes Konto (#270, #3593), das inzwischen archiviert ist oder zu einem anderen Kontenrahmen gehört,
    // lässt den ganzen Vorschlag wegfallen: Auf das eingebaute Konto zurückzufallen wäre eine andere Buchung als
    // die gelernte, und ein Konto des alten Rahmens lehnt die Buchung ohnehin ab
    if (r.own_account_id !== null && (r.own_archived_at !== null || r.own_account === null || r.own_kontenrahmen !== kontenrahmen)) continue;
    const ownAccount =
      r.own_account_id === null
        ? undefined
        : { id: r.own_account_id, account: r.own_account!, name: r.own_account_name ?? "", parentCategory: r.own_parent_category ?? "" };
    const kategorie =
      r.category !== null && r.tax_rate !== null
        ? { kategorie: r.category as DirektKategorie, steuersatz: r.tax_rate, ...(ownAccount ? { ownAccount } : {}) }
        : undefined;
    const value = { kind: r.kind, ...(kategorie ? { kategorie } : ownAccount ? { ownAccount } : {}) };
    // Kostenstellen an Privatem sind freiwillig (#4523) und sagen nichts über die nächste Buchung
    const kosten = direktMitKostenstelle(r.kind) ? gelernteKosten(r, sphaeren) : null;
    result.set(r.key, { ...entry, kinds: mitBankkonto(entry.kinds, value, r, kosten) });
  }
  return result;
}

/** Die gleichartigen Buchungen mit den Kostenstellen, die auf diesem Bankkonto gewählt wurden */
const aufBankkonto = (kinds: Gleichartige[], bankAccountId: string | undefined) =>
  kinds.map(({ kosten, value, ...rest }) => ({ ...rest, value: { ...value, kosten: kosten.get(bankAccountId ?? "") } }));

/** Schlüssel der Historie: Gegenpartei und Richtung (1 Eingang, -1 Abbuchung) */
const historyKey = (key: string | null, amount: number) => (key ? `${key}|${Math.sign(amount)}` : "");

const ibanKey = (iban: string | null) => iban?.replace(/\s/g, "").toUpperCase() || null;
const nameKey = (name: string) => name.trim().toLowerCase() || null;

/**
 * Vorschläge ohne Rechnung aus früheren Zuordnungen derselben Gegenpartei, je Umsatz (siehe learnedDirectBooking):
 * zuerst über die Gegen-IBAN, ohne Treffer dort über den Namen. Zwei Abfragen für alle Umsätze zusammen, damit die
 * Umsatzliste nicht je Zeile fragt. Eine Kategorie nur, wenn sie am Tag des Umsatzes so buchbar ist: Den
 * Kleinunternehmer-Stand prüft die Buchung für den Monat der Zahlung (kategoriebuchung), der Vorschlag ebenso.
 */
export async function learnedDirectSuggestions(
  /** Ohne `bankAccountId` bleiben die Kostenstellen weg */
  txs: { id: string; bankAccountId?: string; amount: number; bookingDate: string; counterpartyIban: string | null; counterpartyName: string }[],
): Promise<Map<string, DirectSuggestion>> {
  const result = new Map<string, DirectSuggestion>();
  if (txs.length === 0) return result;
  const kleinunternehmerAm = await kleinunternehmerHistory();
  // Eine Aufladung gibt es nur im Einzelunternehmen (#1356): ein Vorschlag aus früheren Buchungen entfällt dort
  const company = await loadCompany();
  const { rechtsform, kontenrahmen } = company;
  const sphaeren = sphaerenAktiv(company);
  const byIban = await allocationHistory("iban", [...new Set(txs.flatMap((t) => ibanKey(t.counterpartyIban) ?? []))], kontenrahmen, sphaeren);
  const rest = txs.filter((t) => !byIban.has(historyKey(ibanKey(t.counterpartyIban), t.amount)));
  const byName = await allocationHistory("name", [...new Set(rest.flatMap((t) => nameKey(t.counterpartyName) ?? []))], kontenrahmen, sphaeren);
  for (const t of txs) {
    const iban = byIban.get(historyKey(ibanKey(t.counterpartyIban), t.amount));
    const name = byName.get(historyKey(nameKey(t.counterpartyName), t.amount));
    const history = iban ? { ...iban, basis: "iban" as const } : name ? { ...name, basis: "name" as const } : null;
    const kleinunternehmer = kleinunternehmerAm(lastDayOfMonth(kalenderjahr(t.bookingDate), Number(t.bookingDate.slice(5, 7))));
    const suggestion = history ? learnedDirectBooking(t, aufBankkonto(history.kinds, t.bankAccountId), history.total, history.basis, kleinunternehmer) : null;
    // Spende und Zuschuss nur, solange die Sphären eingeschaltet sind (#3769)
    if (suggestion?.kategorie && sphaerenEinnahmeFehler(suggestion.kategorie.kategorie, sphaeren)) continue;
    // Nur ein eigenes Konto (#3593), das der Server beim Buchen auch annimmt
    const { kind, ownAccount } = suggestion ?? {};
    if (ownAccount && zinsPrivatElternDerBuchung(kind!, t.amount, rechtsform) !== ownAccount.parentCategory) continue;
    if (suggestion && aufRechtsformAngeboten(suggestion.kind, rechtsform)) result.set(t.id, suggestion);
  }
  return result;
}
