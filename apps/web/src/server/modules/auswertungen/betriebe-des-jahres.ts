import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { EUER_IAB_KORREKTUREN } from "@haben/elster";
import { iabEuerWerte } from "../buchhaltung/index.ts";
import { euerJeBetrieb, type JeBetrieb } from "./betriebe-euer.ts";

/** Angaben der Anlage EÜR, die auch ohne Einnahmen und Ausgaben zählen; Belege neben der Jahrespauschale stehen nur nachrichtlich darin (#2944) */
const WERTE_OHNE_SUMME = [...EUER_IAB_KORREKTUREN, "arbeitszimmerNichtAbziehbar"] as const;

/** Ob die Anlage EÜR Werte hat: Einnahmen, Ausgaben oder WERTE_OHNE_SUMME; ohne sie lässt sie sich nicht abgeben (euerIssues, betriebeDesJahres) */
export const euerHatWerte = (data: { einnahmen: number; ausgaben: number; figures: Partial<Record<(typeof WERTE_OHNE_SUMME)[number], number>> }) =>
  data.einnahmen !== 0 || data.ausgaben !== 0 || WERTE_OHNE_SUMME.some((feld) => data.figures[feld]);

/** Ob ein Betrieb für das Jahr eine Anlage EÜR braucht: Werte, oder offene IAB-Prüfungen bzw. -Reste, die `euerIssues` als Fehler meldet */
export const euerBraucht = (data: Parameters<typeof euerHatWerte>[0] & { offeneIabPruefungen: number; offeneIabReste: number }) =>
  euerHatWerte(data) || data.offeneIabPruefungen > 0 || data.offeneIabReste > 0;

/**
 * Die Betriebe, die für ein Jahr eine Anlage EÜR haben (#484, Stufe 3-5), nach der Frist und der Übersicht gleich: die, die eine abgeben
 * können oder schon abgegeben haben. Ein Betrieb zählt, wenn er der Rückfall-Betrieb ist, für das Jahr schon eine Abgabe oder ein Vermerk
 * vorliegt oder seine Anlage EÜR Werte hat: nach derselben Rechnung wie `euerIssues` (euerBraucht), also Einnahmen oder Ausgaben der EÜR je
 * Betrieb (`euerJeBetrieb`, mit Zahlungen ans Finanzamt, verschobenen Vorauszahlungen und Anteilen an Zinsen und Zuschlägen), eine IAB-Korrektur
 * oder ein offener IAB (ungeprüft oder mit abgelaufener Frist), dessen Fehler `euerIssues` meldet. Eine Anlage, bei der `euerIssues` nur
 * „Keine Betriebseinnahmen und -ausgaben im Jahr“ meldet, ließe sich nicht abgeben und sperrte nur das Jahr.
 * Ohne `euerJeBetrieb` (Betriebe ausgeschaltet) lässt sich für Betriebe ohne Abgabe nichts entscheiden: sie zählen alle, das Jahr bleibt offen,
 * bis die Betriebe wieder eingeschaltet und abgegeben sind (die Karte meldet das als Fehler).
 * Den Durchlauf rechnet die Funktion nur, wenn ein Betrieb ohne Abgabe zu prüfen ist; `vorab` ist ein schon gerechneter Durchlauf des Jahres.
 */
export async function betriebeDesJahres(q: Db | Tx, year: number, vorab?: JeBetrieb): Promise<Set<string>> {
  const s = schema.annualSubmissions;
  const [betriebe, abgaben] = await Promise.all([
    q.select({ id: schema.betriebe.id, isFallback: schema.betriebe.isFallback }).from(schema.betriebe),
    q
      .selectDistinct({ id: s.betriebId })
      .from(s)
      .where(and(eq(s.form, "euer"), eq(s.year, year), eq(s.ok, true), inArray(s.kind, ["send", "vermerk"]))),
  ]);
  const dabei = new Set(abgaben.flatMap((r) => (r.id ? [r.id] : [])));
  for (const b of betriebe) if (b.isFallback) dabei.add(b.id);
  const offen = betriebe.filter((b) => !dabei.has(b.id));
  if (offen.length === 0) return dabei;
  const alle = vorab ?? (await euerJeBetrieb(year, q));
  if (!alle) {
    for (const { id } of offen) dabei.add(id);
    return dabei;
  }
  await Promise.all(
    offen.map(async ({ id }) => {
      const euer = alle.je.get(id)?.euer;
      const iab = await iabEuerWerte(year, q, id);
      if (euerBraucht({ einnahmen: euer?.totalEinnahmen ?? 0, ausgaben: euer?.totalAusgaben ?? 0, ...iab })) dabei.add(id);
    }),
  );
  return dabei;
}

/** Schlüssel in den gespeicherten Werten (annual_submissions.figures) einer Anlage EÜR je Betrieb: die Betriebe des Jahres bei dieser Abgabe */
export const BETRIEBE_DES_JAHRES = "betriebeDesJahres";

/**
 * Die Betriebe des Jahres zum Festhalten mit einer Abgabe der Anlage EÜR je Betrieb (unter der Sperre der Abgabe gerechnet, mit dem abgebenden
 * Betrieb); leer ohne Betrieb (gemeinsame Abgabe), dann schreibt Haben den Schlüssel nicht.
 */
export async function betriebeZumFesthalten(q: Db | Tx, year: number, betriebId: string | null): Promise<{ [BETRIEBE_DES_JAHRES]?: string[] }> {
  return betriebId ? { [BETRIEBE_DES_JAHRES]: [...(await betriebeDesJahres(q, year))].sort() } : {};
}

const istStand = (wert: unknown): wert is string[] => Array.isArray(wert) && wert.every((id) => typeof id === "string");

/*
 * Wann die Anlage EÜR eines Jahres abgegeben ist (#484, Stufe 3-5): gemeinsam mit einer Abgabe, je Betrieb erst mit der Abgabe jedes
 * Betriebs, der für das Jahr zählt. Erledigt ist es ohne Rechnung, sobald jeder Betrieb aus dem Stand der letzten Abgabe mit Stand
 * (BETRIEBE_DES_JAHRES) abgegeben hat: Wie bei der gemeinsamen Abgabe öffnet dann eine spätere Buchung oder das Ausschalten der Betriebe das Jahr
 * nicht wieder. Sonst entscheidet die Rechnung von heute (betriebeDesJahres), damit ein Betrieb, der seit dem Stand keine Werte mehr hat (IAB
 * zurückgenommen), das Jahr nicht für immer offen hält. Offen ohne Rechnung ist ein Jahr, in dem der Rückfall-Betrieb fehlt.
 * Übermittelt oder vermerkt zählt gleich; nur erfolgreiche Abgaben zählen.
 * `jahr`: nur dieses Jahr.
 */
export async function euerAbgegebeneJahre(q: Db | Tx = db, jahr?: number): Promise<Set<number>> {
  const s = schema.annualSubmissions;
  const [abgaben, betriebe] = await Promise.all([
    q
      .select({ year: s.year, betriebId: s.betriebId, stand: sql<unknown>`${s.figures} -> ${BETRIEBE_DES_JAHRES}` })
      .from(s)
      .where(and(eq(s.form, "euer"), eq(s.ok, true), inArray(s.kind, ["send", "vermerk"]), jahr === undefined ? undefined : eq(s.year, jahr)))
      .orderBy(asc(s.createdAt), asc(s.id)),
    q.select({ id: schema.betriebe.id, isFallback: schema.betriebe.isFallback }).from(schema.betriebe),
  ]);
  const rueckfall = betriebe.find((b) => b.isFallback)?.id;
  const je = new Map<number, { ids: Set<string | null>; stand: string[] | null }>();
  // Die letzte Abgabe mit Stand gibt ihn (eine Berichtigung hält keinen fest, sie öffnet das Jahr nicht neu)
  for (const { year, betriebId, stand } of abgaben) {
    const eintrag = je.get(year) ?? { ids: new Set(), stand: null };
    je.set(year, { ids: eintrag.ids.add(betriebId), stand: istStand(stand) ? stand : eintrag.stand });
  }
  const jahre = await Promise.all(
    [...je].map(async ([year, { ids, stand }]) => {
      if (ids.has(null)) return year;
      if (rueckfall && !ids.has(rueckfall)) return null;
      if (stand?.every((id) => ids.has(id))) return year;
      return [...(await betriebeDesJahres(q, year))].every((id) => ids.has(id)) ? year : null;
    }),
  );
  return new Set(jahre.filter((year) => year !== null));
}
