import type { Db, Tx } from "../../db/index.ts";
import { additionProblems, assetsForDocument } from "../buchhaltung/index.ts";
import type { Company } from "../stammdaten/index.ts";
import { anlagenDesBelegs } from "./anlagen-des-belegs.ts";
import { DocumentError } from "./document-error.ts";
import type { Document } from "./documents.ts";
import type { Belegposition } from "./positionen.ts";

/*
 * Vorhandene Anlagen am Beleg (#3938): Statt ein Anlagegut anzulegen, erhöht der Beleg dessen Anschaffungskosten. Name, Art,
 * Methode und damit das Anlagekonto kommen immer von der Anlage, nie aus der Eingabe.
 */

type Angaben = { asset: Document["asset"]; furtherAssets: Document["furtherAssets"] };

/** Neben anderen Kategorien gibt es keine Anlage (splitIssues) */
export const KEINE_ANLAGE: Angaben = { asset: null, furtherAssets: null };

/** Ersetzt die Angaben zu vorhandenen Anlagen durch die aktuellen; `lock` hält sie beim Buchen fest */
export async function mitVorhandenenAnlagen<A extends Angaben>(q: Db | Tx, angaben: A, optionen: { lock?: boolean } = {}): Promise<A> {
  const ids = [angaben.asset, ...(angaben.furtherAssets ?? [])].flatMap((a) => (a?.assetId ? [a.assetId] : []));
  if (ids.length === 0) return angaben;
  const anlagen = await assetsForDocument(q, ids, optionen);
  const aktuell = <T extends Document["asset"]>(asset: T): T => {
    if (!asset?.assetId) return asset;
    const anlage = anlagen.get(asset.assetId);
    if (!anlage) throw new DocumentError(`Die Anlage „${asset.name}“ gibt es nicht mehr. Wähle am Beleg eine andere.`, { felder: ["asset"] });
    const { id: assetId, name, kind, method, usefulLifeMonths } = anlage;
    return { ...asset, name, kind, method, usefulLifeMonths, assetId };
  };
  return { ...angaben, asset: aktuell(angaben.asset), furtherAssets: angaben.furtherAssets?.map((a) => aktuell(a)) ?? null };
}

/** Für ein Duplikat: Aus einer inzwischen gelöschten Anlage wird ein neues Anlagegut mit ihren gespeicherten Angaben */
export async function ohneGeloeschteAnlagen(q: Db | Tx, { asset, furtherAssets }: Angaben): Promise<Angaben> {
  const ids = [asset, ...(furtherAssets ?? [])].flatMap((a) => (a?.assetId ? [a.assetId] : []));
  if (ids.length === 0) return { asset, furtherAssets };
  const anlagen = await assetsForDocument(q, ids);
  const bereinigt = <T extends Document["asset"]>(a: T): T => (a?.assetId && !anlagen.has(a.assetId) ? { ...a, assetId: undefined } : a);
  return { asset: bereinigt(asset), furtherAssets: furtherAssets?.map((a) => bereinigt(a)) ?? null };
}

/** Sperrt vorhandene Anlagen vor dem ersten Schreiben, in derselben Reihenfolge wie die AfA: erst Anlagen, dann Audit-Log */
export async function sperreVorhandeneAnlagen(tx: Tx, doc: Angaben): Promise<void> {
  const ids = [doc.asset, ...(doc.furtherAssets ?? [])].flatMap((a) => (a?.assetId ? [a.assetId] : []));
  if (ids.length > 0) await assetsForDocument(tx, ids, { lock: true });
}

/** Was gegen nachträgliche Anschaffungskosten an den gewählten Anlagen spricht, je mit ihrem Namen; `tag` ist der Buchungstag */
export async function nachtragHinweise(
  q: Db | Tx,
  doc: Pick<Document, "asset" | "furtherAssets" | "abrechnung" | "net" | "currency" | "exchangeRate">,
  positionen: readonly Belegposition[],
  company: Company,
  tag: string,
): Promise<string[]> {
  const gewaehlt = anlagenDesBelegs(doc, positionen).filter(({ asset, positionen: eigene }) => asset.assetId && eigene.length > 0);
  const anlagen = await assetsForDocument(
    q,
    gewaehlt.map(({ asset }) => asset.assetId!),
  );
  const kursFehlt = doc.currency !== "EUR" && !doc.exchangeRate;
  const hinweise: string[] = [];
  // Nacheinander: q kann eine Transaktion sein
  for (const { asset, positionen: eigene } of gewaehlt) {
    const anlage = anlagen.get(asset.assetId!);
    // Eine Abrechnung über einen Zeitraum bucht die Differenz, nicht ihre Positionen (#3005)
    // Ohne Kurs steht ein Cent für den offenen Betrag; mit dem Kurs prüft das Buchen erneut
    const net = kursFehlt ? 1 : doc.abrechnung ? doc.net : eigene.reduce((s, p) => s + p.net, 0);
    const { kost1Id = null, kost2Id = null } = eigene[0]!;
    const probleme = anlage ? await additionProblems(q, company, anlage, { date: tag, net, kost1Id, kost2Id }) : ["Die Anlage gibt es nicht mehr"];
    hinweise.push(...probleme.map((p) => `„${asset.name}“: ${p}`));
  }
  return hinweise;
}
