import {
  abziehbarerAnteil,
  abziehbareSteuer,
  dauerbelegPositionen,
  EXPENSE_CATEGORIES,
  gespeicherterAnteil,
  kostenartOf,
  type Cents,
  type ExpenseCategory,
  type Kontenrahmen,
  type PlanKostenart,
} from "@haben/core";
import { inArray } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { positionenJeBeleg } from "../belege/index.ts";
import { bloecke } from "./euer-journal-buchungen.ts";

/*
 * Aufwand von Belegen und Dauerbelegen je Kostenart, ohne abziehbare Vorsteuer: für die bekannten Quellen des Plans (#1611)
 * und dafür, was die Liquiditätsvorschau vom Plan abzieht (#3933).
 */

/** Kostenart eines Erfolgskontos, wie die BWA sie zeigt; null für Bilanzkonten und die Bestandsveränderungen, die niemand plant */
export function planKostenart(kontenrahmen: Kontenrahmen, konto: string): PlanKostenart | null {
  const kostenart = kostenartOf(kontenrahmen, konto);
  return kostenart === "bestandsveraenderungen" ? null : kostenart;
}

/** Kostenart einer Belegkategorie */
export const kategorieKostenart =
  (kontenrahmen: Kontenrahmen, art: "euer" | "bilanz") =>
  (kategorie: ExpenseCategory): PlanKostenart | null =>
    // Sofort abgeschriebene Hardware steht in der BWA der EÜR bei den Abschreibungen (form43Zeile)
    art === "euer" && kategorie === "hardware" ? "abschreibungen" : planKostenart(kontenrahmen, EXPENSE_CATEGORIES[kategorie][kontenrahmen]);

export interface Teilbetrag {
  kostenart: PlanKostenart | null;
  betrag: Cents;
}

type Firma = Parameters<typeof abziehbarerAnteil>[0];
type AngelegterBeleg = Pick<typeof schema.documents.$inferSelect, "id" | "status" | "vorsteuerAbzug" | "vorsteuerAnteil" | "privateShare" | "reverseCharge"> & {
  firma: Firma;
};

/**
 * Aufwand schon angelegter Belege nach ihren eigenen Positionen: Preis, Kategorie oder Privatanteil können seitdem von der Vorlage
 * abweichen. Ohne Kategorie und bei einem Privatanteil in Prozent (alte Belege) fehlt der Beleg, dann gilt die Vorlage. Selbst
 * geschuldete Steuer (§ 13b, Erwerb) zahlt man an das Finanzamt: In der EÜR ist sie nie Aufwand des Belegs.
 */
export async function aufwandDerBelege(
  belege: readonly AngelegterBeleg[],
  art: "euer" | "bilanz",
  kostenart: (kategorie: ExpenseCategory) => PlanKostenart | null,
  q: Db | Tx = db,
) {
  const ids = belege.map((b) => b.id);
  const positionen = await positionenJeBeleg(ids, q);
  const a = schema.documentAmounts;
  const saetze = (await Promise.all(bloecke(ids).map((block) => q.select().from(a).where(inArray(a.documentId, block))))).flat();
  const amSatz = new Map(saetze.map((s) => [`${s.documentId}|${s.taxRate}`, s.vorsteuerAnteil]));
  return new Map(
    belege.flatMap((b): [string, Teilbetrag[]][] => {
      const eigene = positionen.get(b.id) ?? [];
      if (eigene.length === 0 || b.privateShare !== 0 || eigene.some((p) => !p.category)) return [];
      const teile = eigene.map((p) => {
        const satz = p.vorsteuerAnteil ?? amSatz.get(`${b.id}|${p.taxRate}`) ?? null;
        const anteil = b.status === "gebucht" ? gespeicherterAnteil(b, satz) : abziehbarerAnteil(b.firma, satz ?? b.vorsteuerAnteil);
        const steuer = b.reverseCharge && art === "euer" ? 0 : p.tax - abziehbareSteuer(p.tax, anteil);
        return { kostenart: kostenart(p.category as ExpenseCategory), betrag: p.net + steuer };
      });
      return [[b.id, teile]];
    }),
  );
}

/** Aufwand eines Termins nach der Vorlage: Netto und die nicht abziehbare Steuer jeder Position, wie der Beleg bucht */
export function aufwandDerVorlage(
  vorlage: Parameters<typeof dauerbelegPositionen>[0] & { taxShown: boolean; kleinbetrag: boolean },
  firma: Firma,
  kostenart: (kategorie: ExpenseCategory) => PlanKostenart | null,
): Teilbetrag[] {
  const anteil = vorlage.taxShown || vorlage.kleinbetrag ? abziehbarerAnteil(firma, null) : 0;
  return dauerbelegPositionen(vorlage).map((p) => ({ kostenart: kostenart(p.category), betrag: p.net + p.tax - abziehbareSteuer(p.tax, anteil) }));
}
