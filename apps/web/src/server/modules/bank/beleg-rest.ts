import {
  documentOpen,
  formatEuro,
  hatEigenschaft,
  istSteuerkonto,
  ACCOUNTS,
  type Aufwandszeile,
  type Kontenrahmen,
  nachlassDritterPosting,
  zeilenImKontenrahmen,
} from "@haben/core";
import { and, eq, sql } from "drizzle-orm";
import { belegKategorieSql } from "../../db/beleg-kategorie.ts";
import { schema, type Tx } from "../../db/index.ts";
import { belegTotals } from "../umsatzsteuer/index.ts";
import { BankError } from "./bank-error.ts";
import { assertNotCancelled } from "./payment-booking.ts";
import { settledOn } from "./settled-amounts.ts";
import { hatEntnahmezeile, skontoMoeglich } from "./skonto-moeglich.ts";
import { vorsteuerAusgleich } from "./vorsteuer-ausgleich.ts";

/*
 * Rest eines Belegs ausbuchen: die gemeinsame Prüfung für erhaltenes Skonto (write-offs.ts) und den Nachlass eines Dritten
 * (#1895) samt dessen Buchung. Trägt ein Vermittler einen Teil des Preises, etwa der Marktplatz mit einem Gutschein, hat der
 * Lieferant sein volles Entgelt bekommen: Die Vorsteuer bleibt (UStAE 17.2 Abs. 7), nur der Aufwand sinkt (§ 255 Abs. 1 Satz 3
 * HGB). Für Umsatzsteuer und EÜR zählt der Beleg deshalb wie ganz bezahlt (OHNE_ENTGELTMINDERUNG). Ein Nachlass aus der
 * Leistungskette (Hersteller, Großhändler) mindert dagegen die Vorsteuer (UStAE 17.2 Abs. 3) und geht als Skonto.
 */

/** Sperrt den Beleg und prüft, ob und über welchen Betrag sich sein Rest ausbuchen lässt; ohne `amount` ganz */
export async function restAmBeleg(tx: Tx, input: { documentId: string; amount?: number }, art: Parameters<typeof skontoMoeglich>[1] = "Skonto") {
  const [doc] = await tx.select().from(schema.documents).where(eq(schema.documents.id, input.documentId)).for("update");
  if (doc?.status !== "gebucht") throw new BankError("Der Beleg muss erst gebucht sein.");
  if (doc.payment !== "bank") throw new BankError("Der Beleg ist privat oder bar bezahlt; dort gibt es nichts auszubuchen.");
  await assertNotCancelled(tx, doc.id);
  // Die eine Kategorie des Belegs aus seinen Positionen (#1975), beim Altbestand die am Beleg
  const [kategorie] = await tx
    .select({ category: belegKategorieSql(schema.documents.id, schema.documents.category) })
    .from(schema.documents)
    .where(eq(schema.documents.id, doc.id));
  // Dieselbe Prüfung wie in der Überweisungsliste (sepa-transfers.ts): Beide Stellen fragen skontoMoeglich (#1975), damit
  // ein angebotenes Skonto sich auch ausbuchen lässt. Eine Entnahmezeile ist ein Privatanteil, auch ohne Prozentwert am Beleg.
  const { moeglich, grund } = skontoMoeglich(
    {
      reverseCharge: doc.reverseCharge,
      privateShare: doc.privateShare,
      entnahmezeile: await hatEntnahmezeile(doc.id, tx),
      category: kategorie?.category ?? null,
    },
    art,
  );
  if (!moeglich) throw new BankError(grund ?? `${art} auf diesen Beleg wird nicht unterstützt.`);
  const open = documentOpen(doc.gross, await settledOn(tx, "document_id", doc.id));
  const amount = input.amount ?? open;
  if (open === 0 || Math.sign(open) !== Math.sign(amount) || Math.abs(amount) > Math.abs(open)) {
    throw new BankError(`Der Beleg ist nur noch über ${formatEuro(Math.abs(open))} offen.`);
  }
  return { doc, amount };
}

/** Der gebuchte Aufwand des Belegs je Konto und Kostenstelle, mit den Konten des Kontenrahmens `kr` */
async function gebuchterAufwand(tx: Tx, documentId: string, kr: Kontenrahmen): Promise<Aufwandszeile[]> {
  const rows = await tx.execute<{ kontenrahmen: Kontenrahmen; account: string; kost1: string | null; kost2: string | null; betrag: number }>(sql`
    select e.kontenrahmen, l.account, l.kost1, l.kost2, sum(l.debit - l.credit)::bigint as betrag
      from journal_lines l join journal_entries e on e.id = l.entry_id
     where e.source_type = 'document' and e.source_id = ${documentId}
     group by e.kontenrahmen, l.account, l.kost1, l.kost2
    having sum(l.debit - l.credit) <> 0
     order by l.account, l.kost1, l.kost2`);
  return [...rows].flatMap(({ kontenrahmen, ...zeile }) => {
    if (zeile.account === ACCOUNTS[kontenrahmen].verbindlichkeiten || istSteuerkonto(kontenrahmen, zeile.account)) return [];
    const uebertragen = zeilenImKontenrahmen(kontenrahmen, kr, [{ ...zeile, betrag: Number(zeile.betrag) }]);
    if (!uebertragen) {
      throw new BankError(
        `Der Beleg ist im Kontenrahmen ${kontenrahmen} gebucht, und Konto ${zeile.account} hat im ${kr} keine eindeutige Entsprechung. Der Nachlass eines Dritten lässt sich darauf nicht buchen.`,
      );
    }
    return uebertragen;
  });
}

/** Rest eines Belegs als Nachlass eines Dritten: Verbindlichkeiten an den Aufwand des Belegs, die Vorsteuer bleibt */
export async function nachlassDritter(tx: Tx, kr: Kontenrahmen, input: { documentId: string; date: string; amount?: number }) {
  const { doc, amount } = await restAmBeleg(tx, input, "Ein Nachlass eines Dritten");
  if (doc.gross <= 0) throw new BankError("Einen Nachlass eines Dritten gibt es auf eine Rechnung, nicht auf eine Gutschrift.");
  // Je Position eine Kategorie (#1975), beim Altbestand die eine am Beleg
  const { documentSplits: p } = schema;
  const positionen = await tx.select({ category: p.category }).from(p).where(eq(p.documentId, doc.id));
  if ((positionen.length > 0 ? positionen : [doc]).some(({ category }) => category !== null && !hatEigenschaft(category, "aufwand"))) {
    throw new BankError(
      "Der Beleg enthält eine Position, die kein Aufwand ist (etwa Anlagegut oder Einfuhrumsatzsteuer); ein Nachlass eines Dritten lässt sich darauf nicht buchen.",
    );
  }
  const aufwand = await gebuchterAufwand(tx, doc.id, kr);
  if (aufwand.length === 0 || aufwand.some((zeile) => zeile.account === ACCOUNTS[kr].saldenvortrag)) {
    throw new BankError("Der Beleg ist übernommen, sein Aufwand steht nicht im Journal; ein Nachlass eines Dritten lässt sich darauf nicht buchen.");
  }
  // Mehr als den Aufwand kann der Nachlass nicht mindern (§ 255 Abs. 1 Satz 3 HGB), auch nicht zusammen mit einem früheren
  const w = schema.writeOffs;
  const [bisher] = await tx
    .select({ betrag: sql<number>`coalesce(-sum(${w.amount}), 0)::bigint`.mapWith(Number) })
    .from(w)
    .where(and(eq(w.documentId, doc.id), eq(w.kind, "nachlassDritter")));
  const hoechstens = aufwand.reduce((summe, zeile) => summe + zeile.betrag, 0) - bisher!.betrag;
  // `amount` ist bei einem Beleg negativ, wie der offene Betrag
  if (-amount > hoechstens) {
    throw new BankError(
      `Der Nachlass ist höher als der Aufwand des Belegs (noch ${formatEuro(Math.max(hoechstens, 0))}) und lässt sich nicht ausbuchen. Ordne die Zahlung mit „Zuordnen“ als Teilzahlung zu; der Rest bleibt offen.`,
    );
  }
  const lines = nachlassDritterPosting(amount, aufwand, kr);
  // Geparkte Vorsteuer (#693) wie bei einer Kursdifferenz: vor der Ausführung bleibt sie stehen und wird mit ihr frei. Ist
  // das Jahr der Ausführung abgeschlossen, gibt es keine Freigabe; dann zieht der Ausgleich sie
  lines.push(...(await vorsteuerAusgleich(tx, doc, await belegTotals(tx, doc), amount, kr, input.date, true)));
  return {
    amount,
    lines,
    description: `Nachlass eines Dritten · Beleg ${doc.invoiceNumber || doc.filename} · ${doc.supplierName}`,
    target: { invoiceId: null, documentId: doc.id },
  };
}
