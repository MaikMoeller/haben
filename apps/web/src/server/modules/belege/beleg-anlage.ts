import { abziehbareSteuer, abziehbareSteuerJeZeile, assetAccount, type BasisPoints, buchungsAnteil } from "@haben/core";
import { schema, type Tx } from "../../db/index.ts";
import type { Company } from "../stammdaten/index.ts";
import { anlagenDesBelegs } from "./anlagen-des-belegs.ts";
import { belegSummen } from "./belegbuchung.ts";
import { documentAssetMethod } from "./buchungsreife.ts";
import type { Document, DocumentAmount } from "./documents.ts";
import type { Belegposition } from "./positionen.ts";
import { splitLines } from "./splits.ts";

/**
 * Legt die Anlagen an, die beim Buchen eines Belegs der Kategorie „anlage“ entstehen (#1469). Die Anschaffungskosten je
 * Anlage sind das Netto ihrer Positionen und deren nicht abziehbare Vorsteuer (§ 9b Abs. 1 EStG), auf den Cent wie im
 * Journal: Beide rechnen mit abziehbareSteuerJeZeile. Eine Abrechnung über einen Zeitraum (#3005) hat nur eine Anlage und
 * bucht die Differenz, nicht ihre Positionen; ihre Kosten stehen deshalb in den Beträgen je Satz.
 */
export async function anlagenAusBeleg(
  tx: Tx,
  doc: Document,
  positionen: readonly Belegposition[],
  company: Company,
  buchungstag: string,
  wirksameBetraege: readonly DocumentAmount[],
  vorsteuerAbzug: boolean | BasisPoints,
  /** Abziehbarer Anteil je Position bei mehreren Betrieben (#484) */
  anteile: ReadonlyMap<Belegposition, BasisPoints>,
): Promise<void> {
  const anlagen = anlagenDesBelegs(doc, positionen);
  if (anlagen.length === 0) return;
  const summen = belegSummen(doc, [...wirksameBetraege]);
  const zeilen = splitLines(positionen.map((p) => ({ ...p, vorsteuerAnteil: anteile.get(p) ?? p.vorsteuerAnteil ?? null })));
  const { deductible } = abziehbareSteuerJeZeile(summen, zeilen, vorsteuerAbzug);
  const kosten = new Map(positionen.map((p, i) => [p, p.net + p.tax - (deductible.get(i) ?? 0)]));
  const kostenDerDifferenz =
    summen.net + summen.taxes.reduce((sum, t) => sum + t.tax - abziehbareSteuer(t.tax, buchungsAnteil(vorsteuerAbzug, t.vorsteuerAnteil)), 0);
  await tx.insert(schema.assets).values(
    anlagen.map(({ asset, positionen: eigene }, i) => ({
      name: asset.name,
      kind: asset.kind,
      method: asset.method,
      account: assetAccount(asset.kind, asset.method, company.kontenrahmen),
      // Mit der Buchung, damit Anlagenkonto und Anlagenverzeichnis im selben Jahr stehen (Erwerb mit später Rechnung, #2139)
      acquisitionDate: buchungstag,
      cost: doc.abrechnung ? kostenDerDifferenz : eigene.reduce((sum, p) => sum + kosten.get(p)!, 0),
      ...documentAssetMethod(asset, buchungstag),
      documentId: doc.id,
      documentAssetNumber: i + 1,
      // Alle Positionen einer Anlage tragen dieselbe (anlagenZuordnungIssues)
      kost1Id: eigene[0]?.kost1Id ?? null,
      kost2Id: eigene[0]?.kost2Id ?? null,
    })),
  );
}
