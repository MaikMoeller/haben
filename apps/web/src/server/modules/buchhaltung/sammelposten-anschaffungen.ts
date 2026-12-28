import { wertgrenzenIssues } from "@haben/core";
import { asc, between } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { loadCompany, wirtschaftsjahrDerFirma } from "../stammdaten/index.ts";
import { firstYearNet, withAdditions } from "./asset-nachtrag.ts";
import type { Asset } from "./assets.ts";
import { iabHerabsetzungen } from "./iab.ts";

/**
 * Anlagen, die im Wirtschaftsjahr angeschafft und in Haben geführt sind und nach ihrem Wert in einen Sammelposten passen,
 * ob sie darin stehen oder nicht (#3923); leer, wenn es im Jahr keinen gibt. Nicht dabei sind:
 * - übernommene Anlagen aus einem früheren Jahr: Über die Wahl entschied die Buchhaltung davor;
 * - was im selben Jahr wieder abging: Es gehört nicht in den Sammelposten (BMF vom 30.09.2010, Rn. 10).
 */
export async function sammelpostenAnschaffungen(year: number, q: Db | Tx = db): Promise<Pick<Asset, "name" | "method" | "kost1Id">[]> {
  const company = await loadCompany(q);
  const { von, bis } = wirtschaftsjahrDerFirma(company, year);
  const a = schema.assets;
  const rows = await q
    .select()
    .from(a)
    .where(between(a.acquisitionDate, von, bis))
    .orderBy(asc(a.acquisitionDate), asc(a.name), asc(a.id));
  const imJahr = (await withAdditions(q, rows)).filter(
    (asset) => (!asset.openingDate || asset.openingDate <= bis) && !(asset.disposalDate && asset.disposalDate <= bis),
  );
  if (!imJahr.some((asset) => asset.method === "sammelposten")) return [];
  const minderungen = await iabHerabsetzungen(
    imJahr.map((asset) => asset.id),
    q,
  );
  const nettoFuer = firstYearNet(q, company);
  const passt = async (asset: Asset) => {
    if (asset.method === "sammelposten") return true;
    const kosten = asset.cost - (minderungen.get(asset.id) ?? 0);
    return wertgrenzenIssues("sammelposten", await nettoFuer(asset, kosten)).length === 0;
  };
  const passend = await Promise.all(imJahr.map(passt));
  return imJahr.filter((_, i) => passend[i]);
}
