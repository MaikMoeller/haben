import { addDays, VORAUSZAHLUNGS_ARTEN, type Cents, type Steuerart, type VorauszahlungsArt } from "@haben/core";
import { sql } from "drizzle-orm";
import { db } from "../../db/index.ts";

/*
 * Was im Bankabgleich als Steuer zugeordnet ist: nur der Teil „Steuer“ (keine Nebenleistungen), ohne aufgehobene Zuordnungen
 * und ihre Gegenzeilen. Es fehlen Zahlungen über ein Konto, das nicht in Haben steht, und Steuern des Inhabers von
 * einem privaten Konto, denn die lehnt der Abgleich ab (§ 12 Nr. 3 EStG, `steuerzahlung.ts` in @haben/core).
 */

const liste = (werte: readonly (string | number)[]) =>
  sql.join(
    werte.map((w) => sql`${w}`),
    sql`, `,
  );

/** Gezahlt je Steuerart und Bezugsjahr, Erstattungen abgezogen; Schlüssel `art-jahr`, etwa `est-2026` */
export async function gezahlteSteuern(arten: readonly Steuerart[], jahre: readonly number[]): Promise<Map<string, Cents>> {
  const rows = await db.execute<{ art: string; jahr: number; gezahlt: number }>(sql`
    select a.tax_type as art, a.tax_year as jahr, -sum(a.amount) as gezahlt
    from allocations a
    where a.kind = 'steuer' and a.tax_item = 'steuer' and a.reverses_id is null
      and not exists (select 1 from allocations r where r.reverses_id = a.id)
      and a.tax_type in (${liste(arten)}) and a.tax_year in (${liste(jahre)})
    group by a.tax_type, a.tax_year`);
  return new Map([...rows].map((r) => [`${r.art}-${r.jahr}`, Number(r.gezahlt)]));
}

/** Eine Zahlung ist nur dann eine Vorauszahlung, wenn sie höchstens so alt ist; älter gilt die Festsetzung als überholt */
const LETZTE_ZAHLUNG_TAGE = 400;

export interface Vorauszahlung {
  art: VorauszahlungsArt;
  /** Positiv */
  betrag: Cents;
  datum: string;
  transactionId: string;
}

/**
 * Letzte Vorauszahlung je Steuerart: Ausgang für das Jahr der Zahlung. Eine Zahlung für ein früheres Jahr ist eine
 * Nachzahlung aus dem Bescheid, keine Vorauszahlung. Das Jahr der Zahlung ist das Wirtschaftsjahr, in dem sie liegt: Bei
 * abweichendem Wirtschaftsjahr laufen die Vorauszahlungen eines Jahres in dem Wirtschaftsjahr, das in ihm endet (§ 31
 * Abs. 2 KStG, § 19 Abs. 2 GewStG, #2880); im Kalenderjahr ist es dasselbe.
 */
export async function letzteVorauszahlungen(heute: string): Promise<Vorauszahlung[]> {
  const rows = await db.execute<{ art: VorauszahlungsArt; betrag: number; datum: string; transaction_id: string }>(sql`
    select distinct on (a.tax_type) a.tax_type as art, -a.amount as betrag, coalesce(a.date, t.booking_date)::text as datum,
      a.transaction_id
    from allocations a join bank_transactions t on t.id = a.transaction_id
    where a.kind = 'steuer' and a.tax_item = 'steuer' and a.reverses_id is null and a.amount < 0
      and not exists (select 1 from allocations r where r.reverses_id = a.id)
      and a.tax_type in (${liste(VORAUSZAHLUNGS_ARTEN)})
      and a.tax_year = haben_wirtschaftsjahr(coalesce(a.date, t.booking_date))
      and coalesce(a.date, t.booking_date) between ${addDays(heute, -LETZTE_ZAHLUNG_TAGE)} and ${heute}
    order by a.tax_type, coalesce(a.date, t.booking_date) desc, a.created_at desc`);
  return [...rows].map((r) => ({ art: r.art, betrag: Number(r.betrag), datum: r.datum, transactionId: r.transaction_id }));
}
