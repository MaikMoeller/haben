// Der gebuchte Stand der Steuerumbuchungen einer Rechnung mit Verrechnung (#3820)
import {
  ACCOUNTS,
  elternkonto,
  heutigesKonto,
  zeilenImKontenrahmen,
  type AdvanceBalanceChange,
  type AdvanceVatChange,
  type BasisPoints,
  type Kontenrahmen,
  type PostingLine,
  type TaxShare,
} from "@haben/core";
import { and, asc, eq, or, sql } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { family } from "./advance-vat-kette.ts";
import type { ManagedAdvancePlan } from "./advance-vat-plan.ts";
import { verrechnungsZeilen } from "./verrechnung-steuermix.ts";

type Original = ManagedAdvancePlan["original"];

/**
 * Buchungstexte der Umbuchungen (steuerUmbuchungen in advance-vat.ts), dahinter die Rechnungsnummer. Nur sie unterscheiden eine
 * Umbuchung von der eigenen Buchung der Rechnung mit derselben Herkunft: Wer einen Text ändert, muss den alten weiter erkennen.
 */
export const UMBUCHUNGSTEXTE = {
  steuer: { advance: "Umsatzsteuer Anzahlung", refund: "Umsatzsteuer bis zur Rückzahlung" },
  bilanz: { rechnung: "Erlösabgrenzung Rechnung", anzahlung: "Bilanzierung Anzahlung" },
} as const;

async function umbuchungen(original: Original, texte: Record<string, string>, q: Db | Tx) {
  const e = schema.journalEntries;
  const l = schema.journalLines;
  const o = schema.ownAccounts;
  return q
    .select({
      date: e.date,
      kontenrahmen: sql<Kontenrahmen>`${e.kontenrahmen}`,
      account: l.account,
      parent: o.parentCategory,
      debit: l.debit,
      credit: l.credit,
      basis: l.basis,
      kost1: l.kost1,
      kost2: l.kost2,
    })
    .from(e)
    .innerJoin(l, eq(l.entryId, e.id))
    .leftJoin(o, and(eq(o.kontenrahmen, e.kontenrahmen), eq(o.account, l.account)))
    .where(
      and(
        eq(e.sourceType, "invoice"),
        eq(e.sourceId, original.id),
        or(...Object.values(texte).map((text) => sql`starts_with(${e.description}, ${`${text} `})`)),
      ),
    )
    .orderBy(asc(e.date), asc(e.createdAt), asc(l.id));
}

/** Tage der Verrechnungen und ihrer Aufhebungen */
export async function verrechnungstage(original: Original, q: Db | Tx): Promise<Set<string>> {
  const kette = await family(original.id, q);
  const zeilen = await verrechnungsZeilen(
    kette.map((beleg) => beleg.id),
    q,
  );
  return new Set(zeilen.map(({ date }) => date));
}

/** Aus Lexoffice übernommene Rechnungen stehen gegen den Saldenvortrag; ihr Plan ist nicht vollständig gebucht. */
export async function hatVerrechnung(original: Original, q: Db | Tx): Promise<boolean> {
  return !original.lexofficeVoucherId && (await verrechnungstage(original, q)).size > 0;
}

/** Die gebuchten Anteile je Tag, wie postingChanges: Umsatzsteuerkonto nennt den Satz, die Forderung trägt den Anteil zu 0 %. */
export async function gebuchteSteueranteile(original: Original, q: Db | Tx): Promise<AdvanceVatChange[]> {
  return (await umbuchungen(original, UMBUCHUNGSTEXTE.steuer, q)).flatMap(({ date, kontenrahmen, account, debit, credit, basis }) => {
    const konto = heutigesKonto(kontenrahmen, account, "invoice");
    const { ust, ustNichtFaellig } = ACCOUNTS[kontenrahmen];
    if (Object.values<string>(ustNichtFaellig).includes(konto)) return [];
    const rate: BasisPoints = konto === ust[1900] ? 1900 : konto === ust[700] ? 700 : 0;
    const share: TaxShare = { rate, base: basis ?? 0, tax: rate === 0 ? 0 : credit - debit };
    return [{ date, shares: [share] }];
  });
}

/** Die gebuchte Abgrenzung je Tag, wie balanceChanges, in den Konten des eingestellten Kontenrahmens; null ohne eindeutiges Konto */
export async function gebuchteAbgrenzung(original: Original, nach: Kontenrahmen, q: Db | Tx): Promise<AdvanceBalanceChange[] | null> {
  const changes: AdvanceBalanceChange[] = [];
  for (const { date, kontenrahmen, account, parent, debit, credit, kost1, kost2 } of await umbuchungen(original, UMBUCHUNGSTEXTE.bilanz, q)) {
    const konto = heutigesKonto(kontenrahmen, account, "invoice");
    const { erloese, erloeseNullsatz } = ACCOUNTS[kontenrahmen];
    // Vor #3407 stand der Nullsatz auf dem allgemeinen Erlöskonto; gebuchte Erlöse bleiben dort
    const zeile: PostingLine = { account: konto === erloese[0] ? erloeseNullsatz : konto, debit, credit, taxCode: null, kost1, kost2 };
    // Ein eigenes Erlöskonto (#1281) gibt es im anderen Kontenrahmen nicht, dort gilt sein Elternkonto
    const uebertragbar = kontenrahmen === nach ? zeile : { ...zeile, account: elternkonto(kontenrahmen, zeile.account, parent) };
    const lines = zeilenImKontenrahmen(kontenrahmen, nach, [uebertragbar]);
    if (!lines) return null;
    changes.push({ date, lines });
  }
  return changes;
}
