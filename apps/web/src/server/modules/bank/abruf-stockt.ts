import { germanDay, tageBis } from "@haben/core";
import { and, inArray, isNotNull } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { ersterFehlversuch } from "../abrufprotokoll/index.ts";
import { kontenOhneAbruf } from "./konto-stilllegen.ts";

/*
 * Was am Kontoabruf auf die Person wartet, für Fristen und Erinnerungsmail (#4221): Zustimmungen bei Enable Banking mit ihrem
 * Ablauf und Abrufe, die stocken. Nur Bank, Tag und Grund: Der Fehlertext der Bank bleibt an der Verbindung und im Abrufprotokoll.
 * Verbindungen, deren Konten alle stillgelegt oder ausgeschlossen sind, ruft Haben nicht ab und fehlen deshalb.
 */

/** So viele Tage scheitert ein Abruf, bis er als stockend gilt: Ein einzelner Fehlversuch erledigt sich meist am nächsten Tag */
const STOCKT_NACH_TAGEN = 2;

const mitAbruf = <T extends { accounts: { bankAccountId: string }[] }>(verbindungen: T[], ohneAbruf: ReadonlySet<string>): T[] =>
  verbindungen.map((v) => ({ ...v, accounts: v.accounts.filter((a) => !ohneAbruf.has(a.bankAccountId)) })).filter((v) => v.accounts.length > 0);

/** Zustimmungen bei Enable Banking, die bis zum Tag `bis` ablaufen oder schon abgelaufen sind, mit dem deutschen Tag des Ablaufs */
export async function freigabenBis(bis: string): Promise<{ id: string; bank: string; tag: string }[]> {
  const c = schema.bankConnections;
  const rows = await db
    .select({ id: c.id, bank: c.aspspName, validUntil: c.validUntil, accounts: c.accounts })
    .from(c)
    .where(and(inArray(c.status, ["aktiv", "abgelaufen"]), isNotNull(c.validUntil)));
  return mitAbruf(rows, await kontenOhneAbruf())
    .map(({ id, bank, validUntil }) => ({ id, bank, tag: germanDay(validUntil!) }))
    .filter(({ tag }) => tag <= bis);
}

export interface StockenderAbruf {
  /** Was mit dieser Meldung erledigt ist: Mit diesen Schlüsseln als `gemeldet` nennt `stockendeAbrufe` sie nicht noch einmal */
  schluessel: string[];
  bank: string;
  /**
   * „fehler“: Haben versucht es weiter. Sonst geht es ohne die Person nicht weiter: „tan“, die Bank wartet auf eine Freigabe;
   * „abgelaufen“, sie nimmt die Zustimmung vor deren Ablauf nicht mehr an; „angehalten“, sie lehnt den Zugang ab
   */
  grund: "fehler" | "tan" | "abgelaufen" | "angehalten";
  /** Deutscher Tag des ersten Fehlversuchs */
  seit: string;
}

/** Verbindungen, die Haben abruft oder nach einer Ablehnung nicht mehr. Eine abgelaufene Zustimmung steht schon als Frist da */
async function verbindungen(today: string) {
  const { bankConnections: eb, fintsConnections: fints, vividConnections: vivid } = schema;
  const [zustimmungen, fintsRows, vividRows, ohneAbruf] = await Promise.all([
    db
      .select({ id: eb.id, bank: eb.aspspName, status: eb.status, accounts: eb.accounts, validUntil: eb.validUntil })
      .from(eb)
      .where(inArray(eb.status, ["aktiv", "abgelaufen"])),
    db.select({ id: fints.id, bank: fints.bankName, status: fints.status, accounts: fints.accounts }).from(fints),
    db.select({ id: vivid.id, status: vivid.status, accounts: vivid.accounts }).from(vivid),
    kontenOhneAbruf(),
  ]);
  const gueltig = zustimmungen.filter((z) => !z.validUntil || germanDay(z.validUntil) >= today);
  return mitAbruf([...gueltig, ...fintsRows, ...vividRows.map((v) => ({ ...v, bank: "Vivid" }))], ohneAbruf);
}

interface Fehlversuch {
  id: number;
  tag: string;
}

/** Erste Fehlversuche der Konten einer Verbindung, der älteste zuerst; leer, wenn der letzte Abruf jedes Konto geholt hat */
async function ersteFehlversuche(id: string, accounts: { bankAccountId: string }[]): Promise<Fehlversuch[]> {
  const laeufe = await Promise.all(accounts.map((a) => ersterFehlversuch(id, a.bankAccountId)));
  const jeLauf = new Map(laeufe.flatMap((l) => (l ? [[l.id, germanDay(l.gestartetAm)] as const] : [])));
  return [...jeLauf].map(([lauf, tag]) => ({ id: lauf, tag })).sort((a, b) => a.id - b.id);
}

/** Fällt ein Konto aus, bevor der Ausfall eines anderen gemeldet ist, gehört es zu dessen Störung */
function stoerungen(versuche: Fehlversuch[]): Fehlversuch[][] {
  const gruppen: Fehlversuch[][] = [];
  for (const v of versuche) {
    const letzte = gruppen.at(-1);
    if (letzte && tageBis(v.tag, letzte[0]!.tag) < STOCKT_NACH_TAGEN) letzte.push(v);
    else gruppen.push([v]);
  }
  return gruppen;
}

const ANGEHALTEN = { tan: "tan", abgelaufen: "abgelaufen", fehler: "angehalten" } as const;

/**
 * Kontoabrufe über Enable Banking, FinTS und Vivid, die seit zwei Tagen scheitern oder auf eine TAN warten, ohne die schon
 * gemeldeten. Es zählt der erste Fehlversuch seit dem letzten gelungenen Abruf eines Kontos, nicht die Zahl der Versuche:
 * Hält die Bank die Verbindung an, versucht Haben es nicht weiter.
 */
export async function stockendeAbrufe(today: string, gemeldet: ReadonlySet<string> = new Set()): Promise<StockenderAbruf[]> {
  const stockt = (v: Fehlversuch) => tageBis(v.tag, today) <= -STOCKT_NACH_TAGEN;
  const jeVerbindung = (await verbindungen(today)).map(async ({ id, bank, status, accounts }): Promise<StockenderAbruf[]> => {
    const versuche = await ersteFehlversuche(id, accounts);
    const schluessel = (v: Fehlversuch) => `abruf:${id}:${v.id}`;
    if (status === "tan" || status === "abgelaufen" || status === "fehler") {
      // Betrifft die ganze Verbindung: eine Zeile, fällig mit dem Konto, das am längsten stockt. Der eigene Schlüssel meldet sie
      // auch nach einem gemeldeten Ausfall; umgekehrt sind mit ihr die Ausfälle aller Konten erledigt, mit einer TAN auch ihre Ablehnung
      const [erster, letzter] = [versuche[0], versuche.at(-1)];
      if (!erster || !letzter || gemeldet.has(`${schluessel(letzter)}:${status}`) || (status !== "tan" && !stockt(erster))) return [];
      const arten = ["", `:${status}`, ...(status === "tan" ? [":fehler"] : [])];
      return [{ schluessel: versuche.flatMap((v) => arten.map((art) => schluessel(v) + art)), bank, grund: ANGEHALTEN[status], seit: erster.tag }];
    }
    return stoerungen(versuche.filter((v) => !gemeldet.has(schluessel(v))))
      .filter(([erster]) => stockt(erster!))
      .map((gruppe) => ({ schluessel: gruppe.map(schluessel), bank, grund: "fehler", seit: gruppe[0]!.tag }));
  });
  return (await Promise.all(jeVerbindung)).flat().sort((a, b) => a.seit.localeCompare(b.seit) || a.bank.localeCompare(b.bank));
}
