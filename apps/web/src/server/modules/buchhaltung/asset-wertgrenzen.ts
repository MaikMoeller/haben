import { type AssetMethod, betriebeAktiv, type Cents, ordneBetriebeZu, type PositionBetrieb, vorsteuerVorgabe, wertgrenzenIssues } from "@haben/core";
import { and, eq, sql } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { listBetriebe } from "../kostenstellen/index.ts";
import { type Company, kleinunternehmerHistory } from "../stammdaten/index.ts";

/*
 * Grenzen von GWG und Sammelposten an einer Anlage (wertgrenzenIssues): Sie gelten netto, die Anschaffungskosten enthalten
 * ohne Vorsteuerabzug aber die Umsatzsteuer (#3922). Beim Buchen eines Belegs prüft buchungsreife das Netto der Positionen.
 */

interface GrenzAnlage {
  method: AssetMethod;
  acquisitionDate: string;
  kost1Id?: string | null | undefined;
}

interface BestehendeAnlage extends GrenzAnlage {
  cost: Cents;
  documentId: string | null;
  documentAssetNumber: number | null;
}

/**
 * Prüft die Grenze an Anlagen ohne Beleg: für `betrag`, die Anschaffungskosten, nach einem IAB die geminderten (§ 7g
 * Abs. 2 Satz 3 EStG). Ohne Vorsteuerabzug reicht es, wenn der Betrag selbst oder der Betrag ohne 19 % Umsatzsteuer in die
 * Grenzen passt: Ob er sie enthält, weiß Haben dort nicht. Die Stammdaten dazu lädt eine Prüfung höchstens einmal.
 */
export function wertgrenzenPruefer(q: Db | Tx, company: Company) {
  const mitAbzug = vorsteuerabzugPruefer(q, company);
  return async (anlage: GrenzAnlage, betrag: Cents): Promise<string[]> => {
    const issues = wertgrenzenIssues(anlage.method, betrag);
    if (issues.length === 0) return issues;
    return (await mitAbzug(anlage)) ? issues : wertgrenzenIssues(anlage.method, ohneUmsatzsteuer(betrag));
  };
}

export const wertgrenzenDerAnlage = (q: Db | Tx, company: Company, anlage: GrenzAnlage, betrag: Cents): Promise<string[]> =>
  wertgrenzenPruefer(q, company)(anlage, betrag);

/**
 * Grenzen einer bestehenden Anlage für `kosten`, ihre Anschaffungskosten nach einem IAB (§ 7g Abs. 2 Satz 3 EStG): Mit
 * Beleg zählt dessen Netto, anteilig zum geminderten Betrag.
 */
export async function wertgrenzenNachMinderung(q: Db | Tx, company: Company, anlage: BestehendeAnlage, kosten: Cents): Promise<string[]> {
  if (!anlage.documentId) return wertgrenzenDerAnlage(q, company, anlage, kosten);
  return wertgrenzenIssues(anlage.method, await nettoNachMinderung(q, company)(anlage, kosten));
}

/**
 * Netto einer bestehenden Anlage für `kosten`, ihre Anschaffungskosten nach einem IAB: mit Beleg dessen Netto, anteilig zum
 * geminderten Betrag, sonst die Kosten, ohne Vorsteuerabzug ohne 19 % Umsatzsteuer. Für mehrere Anlagen einmal aufrufen:
 * Die Stammdaten lädt eine Rechnung höchstens einmal.
 */
export function nettoNachMinderung(q: Db | Tx, company: Company) {
  const mitAbzug = vorsteuerabzugPruefer(q, company);
  return async (anlage: BestehendeAnlage, kosten: Cents): Promise<Cents> => {
    if (anlage.documentId) {
      const netto = await belegNetto(q, anlage.documentId, anlage.documentAssetNumber ?? 1);
      return Math.round((kosten * netto) / anlage.cost);
    }
    return (await mitAbzug(anlage)) ? kosten : ohneUmsatzsteuer(kosten);
  };
}

const ohneUmsatzsteuer = (betrag: Cents): Cents => Math.round((betrag * 100) / 119);

/** Ob eine Anlage Vorsteuerabzug hat; lädt die Stammdaten erst bei der ersten Frage und nur einmal */
function vorsteuerabzugPruefer(q: Db | Tx, company: Company) {
  const geladen: { stammdaten?: ReturnType<typeof vorsteuerStammdaten> } = {};
  return async (anlage: GrenzAnlage): Promise<boolean> => {
    geladen.stammdaten ??= vorsteuerStammdaten(q, company);
    return (await geladen.stammdaten)(anlage);
  };
}

/** Vorsteuerabzug am Anschaffungstag: nie als Kleinunternehmer, sonst nach dem Betrieb der KOST1, ohne sie dem Rückfall (#484) */
async function vorsteuerStammdaten(q: Db | Tx, company: Company) {
  const kleinunternehmer = await kleinunternehmerHistory(q);
  const betriebe = betriebeAktiv(company) ? await listBetriebe(q) : null;
  const cc = schema.costCenters;
  const zuordnung = new Map((betriebe ? await q.select({ id: cc.id, betriebId: cc.betriebId }).from(cc) : []).map((k) => [k.id, k.betriebId]));
  return ({ acquisitionDate, kost1Id = null }: GrenzAnlage): boolean => {
    const position = { kost1Id };
    const betrieb: PositionBetrieb | null = betriebe ? (ordneBetriebeZu([position], zuordnung, betriebe).get(position) ?? null) : null;
    return vorsteuerVorgabe({ kleinunternehmer: kleinunternehmer(acquisitionDate), ohneVorsteuerabzug: company.ohneVorsteuerabzug }, betrieb) !== 0;
  };
}

/** Netto der Anlage am Beleg wie beim Buchen (anlagenIssues): bei mehreren Anlagen ihre Positionen, sonst der Beleg */
export async function belegNetto(q: Db | Tx, documentId: string, assetNumber: number): Promise<Cents> {
  const d = schema.documents;
  const [doc] = await q.select({ net: d.net, weitere: d.furtherAssets }).from(d).where(eq(d.id, documentId));
  // Eine Abrechnung hat höchstens eine Anlage (abrechnungKontierung), dort zählt also der Beleg
  if (!doc!.weitere?.length) return doc!.net;
  const s = schema.documentSplits;
  const positionen = await q
    .select({ net: s.net })
    .from(s)
    .where(and(eq(s.documentId, documentId), sql`coalesce(${s.assetNumber}, 1) = ${assetNumber}`));
  return positionen.reduce((summe, p) => summe + p.net, 0);
}
