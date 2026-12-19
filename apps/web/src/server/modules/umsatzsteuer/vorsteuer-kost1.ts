import {
  ACCOUNTS,
  monatsendeVon,
  teile13bNachGewichten,
  teileNachGewichten,
  type BasisPoints,
  type Kost1Betrag,
  type Kost1JeSatz,
  type Steuer13b,
  type Teil13b,
  type TaxShare,
} from "@haben/core";
import { sql } from "drizzle-orm";
import type { Tx } from "../../db/index.ts";
import { customRateOf, satzZumSchluessel, ZWISCHENKONTEN } from "./vorsteuer-anteile.ts";

/*
 * KOST1 der Folgebuchungen auf einen Beleg (#484): Ausgleich, Freigabe, Skonto und die Umbuchung der Steuer nach § 13b teilen
 * ihren Anteil im Verhältnis des Standes, den die geparkte Steuer je KOST1 gerade hat. Der Stand ist das Journal des Belegs
 * auf den Parkkonten: die Belegbuchung, Zuordnungen, Verrechnungen, Ausbuchungen und Freigaben bis zum Tag der Buchung (spätere
 * Freigaben stehen schon ab dem Buchen im Journal). Ein Ausgleich nimmt davon anteilig weg, der letzte genau den Rest, und das
 * Konto endet je KOST1 bei null. Trägt die Buchung des Belegs keine KOST1 an der Steuer, ist alles leer und bucht wie bisher.
 */

const UST_PARK: readonly string[] = [ACCOUNTS.SKR03.ustRcNochNichtEntstanden, ACCOUNTS.SKR04.ustRcNochNichtEntstanden];
const VORSTEUER: readonly string[] = [...Object.values(ACCOUNTS.SKR03.vorsteuer), ...Object.values(ACCOUNTS.SKR04.vorsteuer)];

/** Salden (Soll minus Haben) der Zeilen des Belegs auf diesen Konten je Steuerschlüssel und KOST1, bis `bis` (null: alle Tage) */
async function salden(tx: Tx, documentId: string, konten: readonly string[], bis: string | null) {
  const rows = await tx.execute<{ tax_code: string | null; kost1: string | null; saldo: number }>(sql`
    select l.tax_code, l.kost1, sum(l.debit - l.credit)::bigint as saldo
      from journal_lines l
      join journal_entries e on e.id = l.entry_id
     where l.account in (${sql.join(
       konten.map((konto) => sql`${konto}`),
       sql`, `,
     )})
       and ((e.source_type = 'document' and e.source_id = ${documentId})
         or (e.source_type = 'allocation' and e.source_id in (select id from allocations where document_id = ${documentId}))
         or (e.source_type = 'verrechnung' and e.source_id in (select id from document_settlements where document_id = ${documentId}))
         or (e.source_type = 'ausbuchung' and e.source_id in (select id from write_offs where document_id = ${documentId}))
         or (e.source_type = 'freigabe' and e.source_id = ${documentId}))
       and (${bis}::date is null or e.source_type <> 'freigabe' or e.date <= ${bis}::date)
     group by l.tax_code, l.kost1`);
  return [...rows].map((r) => ({ taxCode: r.tax_code, kost1: r.kost1, saldo: Number(r.saldo) }));
}

/** Stand je Satz und KOST1 auf den Konten; der Betrag trägt das Vorzeichen der Buchung (Rechnung positiv, Gutschrift negativ) */
async function gewichteJeSatz(tx: Tx, documentId: string, konten: readonly string[], bis: string | null): Promise<Map<BasisPoints, Kost1Betrag[]>> {
  const eigenerSatz = await customRateOf(tx, documentId);
  const gewichte = new Map<BasisPoints, Kost1Betrag[]>();
  for (const { taxCode, kost1, saldo } of await salden(tx, documentId, konten, bis)) {
    const rate = satzZumSchluessel(taxCode, eigenerSatz);
    if (rate === null || saldo === 0) continue;
    gewichte.set(rate, [...(gewichte.get(rate) ?? []), { kost1, betrag: saldo }]);
  }
  return gewichte;
}

/** Stand der Vorsteuer auf dem Zwischenkonto je Satz und KOST1, wie ein Ausgleich oder eine Freigabe zum Tag `datum` ihn vorfindet */
export const zwischenkontoGewichte = (tx: Tx, documentId: string, datum: string | null) => gewichteJeSatz(tx, documentId, ZWISCHENKONTEN, datum);

/** Stand der Vorsteuer auf den Vorsteuerkonten je Satz und KOST1: Grundlage für die Minderung durch ein Skonto */
export const vorsteuerkontoGewichte = (tx: Tx, documentId: string) => gewichteJeSatz(tx, documentId, VORSTEUER, null);

/** Die KOST1-Teile eines Ausgleichs oder einer Freigabe der Vorsteuer; `undefined`, wenn der Stand keine KOST1 trägt */
export async function vorsteuerKost1(tx: Tx, documentId: string, anteile: readonly TaxShare[], datum: string | null): Promise<Kost1JeSatz | undefined> {
  const gewichte = await zwischenkontoGewichte(tx, documentId, datum);
  return gewichte.size === 0 ? undefined : teileNachGewichten(gewichte, anteile);
}

/**
 * Die KOST1-Teile einer Umbuchung der Steuer nach § 13b: Der Stand der geparkten Umsatzsteuer und der Vorsteuer § 13b je KOST1
 * zum Ende des Monats von `datum` (alle Umbuchungen sind monatsweise). `undefined` ohne KOST1.
 */
export async function steuer13bKost1(tx: Tx, documentId: string, anteil: Steuer13b, datum: string): Promise<Teil13b[] | undefined> {
  const bis = monatsendeVon(datum);
  const je = (rows: { kost1: string | null; saldo: number }[], vorzeichen: 1 | -1) => rows.map(({ kost1, saldo }) => ({ kost1, betrag: vorzeichen * saldo }));
  const steuer = je(await salden(tx, documentId, UST_PARK, bis), -1);
  const vorsteuer = je(
    (await salden(tx, documentId, ZWISCHENKONTEN, bis)).filter((s) => s.taxCode === "VSt13b"),
    1,
  );
  if (![...steuer, ...vorsteuer].some((g) => g.kost1)) return undefined;
  return teile13bNachGewichten(anteil, { steuer, vorsteuer });
}
