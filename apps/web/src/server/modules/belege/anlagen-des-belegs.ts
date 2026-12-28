import { assetAccount, type Kontenrahmen } from "@haben/core";
import type { DocumentAsset } from "../../db/schema.ts";
import type { Document } from "./documents.ts";
import { belegKategorie, type Belegposition } from "./positionen.ts";

/*
 * Die Anlagen eines Belegs der Kategorie „anlage“ und ihre Positionen (#1469). Die erste steht in `documents.asset`, weitere
 * in `documents.further_assets`; eine Position nennt ihre mit `assetNumber`. Ohne Nummer gehört sie zur ersten: Ein Beleg
 * mit einer Anlage und mehreren Positionen bleibt eine Anlage.
 */

type Angaben = Pick<Document, "asset" | "furtherAssets">;

export interface BelegAnlage {
  /** Mit `assetId` eine vorhandene Anlage, deren Kosten der Beleg erhöht (#3938) */
  asset: DocumentAsset;
  positionen: Belegposition[];
}

/** Nummer der Anlage, zu der eine Position gehört */
export const anlagenNummer = (p: Pick<Belegposition, "assetNumber">): number => p.assetNumber ?? 1;

/** Die Anlagen in der Reihenfolge ihrer Nummern, je mit ihren Positionen; leer, wenn der Beleg keine Anlage ist */
export function anlagenDesBelegs(beleg: Angaben, positionen: readonly Belegposition[]): BelegAnlage[] {
  if (belegKategorie(positionen) !== "anlage" || !beleg.asset) return [];
  return [beleg.asset, ...(beleg.furtherAssets ?? [])].map((asset, i) => ({ asset, positionen: positionen.filter((p) => anlagenNummer(p) === i + 1) }));
}

/** Anlagekonto je Position */
export function anlagekonten(beleg: Angaben, positionen: readonly Belegposition[], kontenrahmen: Kontenrahmen): Map<Belegposition, string> {
  return new Map(
    anlagenDesBelegs(beleg, positionen).flatMap(({ asset, positionen: eigene }) =>
      eigene.map((p) => [p, assetAccount(asset.kind, asset.method, kontenrahmen)] as const),
    ),
  );
}

/** Unterscheidet Positionen verschiedener Anlagen in der Kontierung; sonst null, damit eine Kategorie eine Kontierung bleibt */
export const anlageDerKontierung = (beleg: Pick<Document, "furtherAssets">, p: Pick<Belegposition, "category" | "assetNumber">): number | null =>
  p.category === "anlage" && beleg.furtherAssets?.length ? anlagenNummer(p) : null;

/** Was an der Zuordnung der Positionen zu den Anlagen nicht passt; leere Liste = jede Anlage hat Positionen mit einer Kostenstelle */
export function anlagenZuordnungIssues(beleg: Angaben, positionen: readonly Belegposition[]): string[] {
  const anlagen = anlagenDesBelegs(beleg, positionen);
  if (anlagen.length === 0) return [];
  const ohneAnlage = positionen.flatMap((p, i) =>
    p.category === "anlage" && anlagenNummer(p) > anlagen.length ? [`Position ${i + 1} gehört zu keinem Anlagegut des Belegs`] : [],
  );
  const mehrfach = anlagen.filter(({ asset }, i) => asset.assetId && anlagen.findIndex((a) => a.asset.assetId === asset.assetId) !== i);
  const jeAnlage = anlagen.flatMap(({ asset, positionen: eigene }) => {
    if (eigene.length === 0) return [`Das Anlagegut „${asset.name}“ hat keine Position; ordne ihm eine zu oder entferne es`];
    const kostenstellen = new Set(eigene.map((p) => JSON.stringify([p.kost1Id ?? null, p.kost2Id ?? null])));
    return kostenstellen.size > 1 ? [`„${asset.name}“: Alle Positionen brauchen dieselbe Kostenstelle`] : [];
  });
  return [...ohneAnlage, ...mehrfach.map(({ asset }) => `„${asset.name}“ ist mehrfach gewählt; ordne die Positionen einem Anlagegut zu`), ...jeAnlage];
}
