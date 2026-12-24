import {
  ASSET_ACCOUNTS,
  FORM01,
  FORM01_ZEILEN,
  afaZeile,
  anlagenVermerk,
  nachweisOrdnung,
  anlagenPosten,
  depreciationAccount,
  form01,
  form01Betrag,
  form01Zeile,
  imZeitraum,
  jahreVon,
  resolveOwnAccount,
  restbuchwertKonto,
  type AfaVerteilung,
  type BwaAnlagenJahr,
  type BwaNachweisZeile,
  type Cents,
  type Form01Saldo,
  type Form01Werte,
  type Form01Zeile,
  type Kontenrahmen,
  type Zeitraum,
} from "@haben/core";
import { and, eq, gte, inArray, lte, ne, not, or, sql, type SQL } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { accountName, anlagenFuerBwa } from "../buchhaltung/index.ts";
import { loadCompany, wirtschaftsjahrEinstellung } from "../stammdaten/index.ts";
import { loadOwnAccountParents, refreshOwnAccountNames } from "../eigene-konten/index.ts";

/*
 * Kurzfristige Erfolgsrechnung (DATEV-Form 01) für GmbH und UG (#1380): periodengerecht aus den Salden der Konten im
 * Journal nach Buchungsdatum, wie die GuV im Jahresabschluss. Mit manuellen Buchungen und Abschlussbuchungen, ohne
 * Eröffnungsbuchungen (sie übernehmen nur Bestände). Ein eigenes Sachkonto (#270) zählt in der Zeile seiner
 * Elternkategorie wie in GuV und E-Bilanz; im Drilldown steht es mit seiner eigenen Nummer, damit der Link das
 * Kontenblatt mit seinen Buchungen öffnet. Die regelmäßige AfA aus dem Anlagenverzeichnis steht monatlich anteilig (#1635,
 * bwa-afa.ts): Die gebuchte verlässt den Buchungstag, eine noch nicht gebuchte kommt mit dem Restbuchwert aus dem Plan.
 */

/** Saldo eines Kontos im Zeitraum, mit der Nummer, wie gebucht; aus Buchungen des Anlagenverzeichnisses je Anlage */
interface KontoSaldo extends Form01Saldo {
  konto: string;
  anlage?: { id: string; name: string };
  /** Aus dem Plan statt aus einer Buchung */
  ausPlan?: boolean;
}

/** Konten der regelmäßigen AfA (AfA, Kfz, GWG, Sammelposten) je Kontenrahmen; SKR04 4855 etwa ist dort ein Restbuchwert */
function regelmaessigeAfa(): SQL {
  const e = schema.journalEntries;
  const l = schema.journalLines;
  const konten = (kr: Kontenrahmen) => {
    const k = ASSET_ACCOUNTS[kr];
    return and(eq(e.kontenrahmen, kr), inArray(l.account, [k.afa, k.afaKfz, k.afaGwg, k.afaSammelposten]))!;
  };
  return and(eq(e.sourceType, "asset"), or(konten("SKR03"), konten("SKR04")))!;
}

/** Salden aller Konten im Zeitraum, beide Grenzen eingeschlossen, ohne die regelmäßige AfA aus dem Anlagenverzeichnis */
async function salden(zeitraum: Zeitraum, q: Db | Tx): Promise<KontoSaldo[]> {
  const e = schema.journalEntries;
  const l = schema.journalLines;
  const a = schema.assets;
  const rows = await q
    .select({ kontenrahmen: e.kontenrahmen, account: l.account, anlageId: a.id, anlageName: a.name, saldo: sql<string>`sum(${l.debit} - ${l.credit})` })
    .from(l)
    .innerJoin(e, eq(l.entryId, e.id))
    // Restbuchwert und Entnahme einer Anlage: im Drilldown und im Nachweis auch nach dem Buchen mit ihrem Namen
    .leftJoin(a, and(eq(e.sourceType, "asset"), eq(a.id, e.sourceId)))
    // Herkunft „eroeffnung“: Saldenvorträge aus der Vorbuchhaltung, wie in der Saldenliste (ledger.ts)
    .where(and(gte(e.date, zeitraum.von), lte(e.date, zeitraum.bis), ne(e.sourceType, "eroeffnung"), not(regelmaessigeAfa())))
    .groupBy(e.kontenrahmen, l.account, a.id, a.name);
  const eigene = { SKR03: await loadOwnAccountParents("SKR03", q), SKR04: await loadOwnAccountParents("SKR04", q) };
  return rows
    .map((r) => {
      const kontenrahmen = r.kontenrahmen as Kontenrahmen;
      return {
        kontenrahmen,
        konto: r.account,
        account: resolveOwnAccount(kontenrahmen, r.account, eigene[kontenrahmen]),
        saldo: Number(r.saldo),
        ...(r.anlageId !== null && r.anlageName !== null ? { anlage: { id: r.anlageId, name: r.anlageName } } : {}),
      };
    })
    .filter((r) => r.saldo !== 0);
}

/** Ein Betrag aus dem Anlagenverzeichnis auf seinem Konto, mit Datum, Anlage und wie die BWA ihn verteilt */
interface AnlagenSaldo extends KontoSaldo {
  datum: string;
  anlage: { id: string; name: string };
  verteilung?: AfaVerteilung;
}

/**
 * Die Beträge der Anlagen auf ihren Konten: die regelmäßige AfA anteilig, gebucht wie im Journal, sonst laut Plan, dazu ohne
 * Buchung der Restbuchwert am Abgangstag. Sonder-AfA, Privatnutzung und Entnahme gibt es nur im Einzelunternehmen (Form 43):
 * GmbH und UG rechnen handelsrechtlich (assets-bwa.ts).
 */
async function anlagenSalden(anlagen: readonly BwaAnlagenJahr[], q: Db | Tx): Promise<AnlagenSaldo[]> {
  const kontenrahmen = (await loadCompany(q)).kontenrahmen;
  const e = schema.journalEntries;
  const l = schema.journalLines;
  // Gebuchte AfA je Wirtschaftsjahr wie asset_depreciations.year (#2880)
  const jahr = sql<number>`haben_wirtschaftsjahr(${e.date})`;
  const gebucht = new Map(
    (
      await q
        .select({ id: e.sourceId, jahr, saldo: sql<string>`sum(${l.debit} - ${l.credit})` })
        .from(l)
        .innerJoin(e, eq(l.entryId, e.id))
        .where(regelmaessigeAfa())
        .groupBy(e.sourceId, jahr)
    ).map((r) => [`${r.id}|${r.jahr}`, Number(r.saldo)]),
  );
  return anlagen.flatMap((a) =>
    anlagenPosten(a, gebucht.get(`${a.id}|${a.jahr}`)).flatMap(({ datum, zeilen, verteilung }) =>
      (Object.entries(zeilen) as [string, Cents][]).flatMap(([zeile, saldo]): AnlagenSaldo[] => {
        const konto =
          zeile === afaZeile(a.method)
            ? depreciationAccount(a.kind, a.method, kontenrahmen)
            : zeile === "restbuchwert"
              ? restbuchwertKonto(kontenrahmen, null, saldo)
              : null;
        return konto
          ? [{ kontenrahmen, konto, account: konto, saldo, datum, anlage: { id: a.id, name: a.name }, ausPlan: true, ...(verteilung ? { verteilung } : {}) }]
          : [];
      }),
    ),
  );
}

/** Die Form 01 je Zeitraum; null bleibt null (kein Vergleich) */
export async function form01Werte(zeitraeume: readonly (Zeitraum | null)[], q: Db | Tx, anlagen: readonly BwaAnlagenJahr[]): Promise<(Form01Werte | null)[]> {
  const ausAnlagen = await anlagenSalden(anlagen, q);
  const werte: (Form01Werte | null)[] = [];
  for (const z of zeitraeume) werte.push(z ? form01([...(await salden(z, q)), ...ausAnlagen.filter((s) => imZeitraum(z, s.datum))]) : null);
  return werte;
}

/** Ein Konto in einer Zeile der Form 01 */
export interface BwaForm01Konto {
  konto: string;
  name: string;
  kontenrahmen: Kontenrahmen;
  /** Betrag in der Zeile: Erträge mit Haben-Saldo, Aufwand mit Soll-Saldo positiv */
  betrag: Cents;
}

type SaldoMitAnlage = KontoSaldo & Partial<Pick<AnlagenSaldo, "verteilung">>;

/** Salden und Beträge aus dem Anlagenverzeichnis im Zeitraum */
async function saldenMitAnlagen(zeitraum: Zeitraum, q: Db | Tx): Promise<SaldoMitAnlage[]> {
  const einstellung = wirtschaftsjahrEinstellung(await loadCompany(q));
  const anlagen = await anlagenSalden(await anlagenFuerBwa(jahreVon(zeitraum, einstellung), q), q);
  return [...(await salden(zeitraum, q)), ...anlagen.filter((s) => imZeitraum(zeitraum, s.datum))];
}

/** Die Konten einer Zeile mit Saldo, die größten zuerst */
function kontenDerZeile(salden: readonly SaldoMitAnlage[], zeile: Form01Zeile): BwaForm01Konto[] {
  const je = new Map<string, BwaForm01Konto>();
  for (const s of salden) {
    if (form01Zeile(s.kontenrahmen, s.account) !== zeile) continue;
    const key = `${s.kontenrahmen}|${s.konto}`;
    const k = je.get(key) ?? { konto: s.konto, name: accountName(s.kontenrahmen, s.konto), kontenrahmen: s.kontenrahmen, betrag: 0 };
    k.betrag += form01Betrag(zeile, s.saldo);
    je.set(key, k);
  }
  return [...je.values()].filter((k) => k.betrag !== 0).sort((a, b) => Math.abs(b.betrag) - Math.abs(a.betrag) || a.konto.localeCompare(b.konto));
}

/** Eine Anlage in einer Zeile der Form 01: ihr Betrag im Zeitraum, laut Plan oder gebucht (#1635) */
export interface BwaForm01Anlage {
  id: string;
  name: string;
  betrag: Cents;
}

type AnlageMitVermerk = BwaForm01Anlage & { verteilungen: Set<AfaVerteilung>; ausPlan: boolean };

/** Die Anlagen einer Zeile, die größten zuerst; mit Verteilungen und Herkunft ihrer Beträge für den Kontennachweis */
function anlagenDerZeile(salden: readonly SaldoMitAnlage[], zeile: Form01Zeile): AnlageMitVermerk[] {
  const je = new Map<string, AnlageMitVermerk>();
  for (const s of salden) {
    if (!s.anlage || form01Zeile(s.kontenrahmen, s.account) !== zeile) continue;
    const a = je.get(s.anlage.id) ?? { ...s.anlage, betrag: 0, verteilungen: new Set<AfaVerteilung>(), ausPlan: false };
    a.betrag += form01Betrag(zeile, s.saldo);
    if (s.verteilung) a.verteilungen.add(s.verteilung);
    a.ausPlan ||= s.ausPlan ?? false;
    je.set(a.id, a);
  }
  return [...je.values()].filter((a) => a.betrag !== 0).sort((a, b) => Math.abs(b.betrag) - Math.abs(a.betrag) || a.name.localeCompare(b.name, "de"));
}

/** Was in einer Zeile der Form 01 im Zeitraum steht: die Konten mit Saldo und die Anlagen darin, je die größten zuerst */
export async function bwaForm01Details(
  zeitraum: Zeitraum,
  zeile: Form01Zeile,
  q: Db | Tx = db,
): Promise<{ konten: BwaForm01Konto[]; anlagen: BwaForm01Anlage[] }> {
  await refreshOwnAccountNames(q);
  const salden = await saldenMitAnlagen(zeitraum, q);
  return {
    konten: kontenDerZeile(salden, zeile),
    anlagen: anlagenDerZeile(salden, zeile).map(({ id, name, betrag }) => ({ id, name, betrag })),
  };
}

/**
 * Kontennachweis der Form 01 für den Export (#1635): je Zeile mit Beträgen die Konten nach Nummer und darunter die Anlagen,
 * deren Beträge schon in den Konten stehen, mit dem Vermerk, wie die BWA sie verteilt. Die Salden einmal für alle Zeilen.
 */
export async function bwaForm01Nachweis(zeitraum: Zeitraum, q: Db | Tx = db): Promise<BwaNachweisZeile[]> {
  await refreshOwnAccountNames(q);
  const salden = await saldenMitAnlagen(zeitraum, q);
  return FORM01.flatMap((d) => {
    if (!(FORM01_ZEILEN as readonly string[]).includes(d.key)) return [];
    const zeile = d.key as Form01Zeile;
    const posten = kontenDerZeile(salden, zeile)
      .map((k) => ({ konto: k.konto, bezeichnung: k.name, betrag: k.betrag }))
      .sort(nachweisOrdnung);
    if (posten.length === 0) return [];
    const davon = anlagenDerZeile(salden, zeile)
      .map((a) => ({ konto: null, bezeichnung: a.name, betrag: a.betrag, vermerk: anlagenVermerk(a.verteilungen, a.ausPlan) }))
      .sort(nachweisOrdnung);
    return [{ key: d.key, label: d.label, posten, davon }];
  });
}
