import {
  abschluss,
  gewinnermittlungImJahr,
  isKapitalgesellschaft,
  offeneVortragskonten,
  type Abschluss,
  type Bundesland,
  type Wirtschaftsjahr,
} from "@haben/core";
import { and, count, eq, gte, lte, ne, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { loadCompany, wirtschaftsjahrDerFirma } from "../stammdaten/index.ts";
import { accountName, ledgerRangeDerFirma, offeneAfa, saldenliste } from "../buchhaltung/index.ts";
import { inVorlageSql } from "../../db/vorlagegrundlage.ts";
import { lohnAbschlussHinweise } from "./abschluss-lohn.ts";

/*
 * Jahresabschluss einer GmbH oder UG: Bilanz und GuV der Kleinstkapitalgesellschaft (abschluss in @haben/core) und das
 * Abschließen des Jahres. Die Datenbank sperrt das Jahr (0098) und prüft die Buchungen gegen ihre Dokumente (0501).
 */

export class AbschlussError extends UserError {}

export interface AbschlussHinweis {
  /** Sperrt nur, weil das Jahr noch läuft: Die Jahreserklärung sagt das einmal am Seitentitel */
  laufend?: true;
  /** fehler: hindert den Abschluss; hinweis: zu klären, hindert ihn nicht */
  tone: "fehler" | "hinweis";
  text: string;
  /** Fehlende AfA oder Privatnutzung: Der Abschluss kann sie unter Umständen mitbuchen (AbschlussAfaStand, #3545) */
  afa?: true;
}

export interface JahresabschlussStatus {
  closedAt: Date;
  entries: number;
  /** Stimmen Zahl und Prüfwert der Buchungen noch mit dem Abschluss überein? */
  intact: boolean;
}

/** Was vor dem Abschluss noch zu buchen ist; dieselben Fragen wie beim Jahreswechsel der Firmendaten */
async function openWork(year: number, wj: Wirtschaftsjahr, q: Db | Tx, land: Bundesland | null): Promise<AbschlussHinweis[]> {
  const { anlagen: pendingAssets, fahrzeuge } = await offeneAfa(year, q);
  const [documents] = await q
    .select({ n: count() })
    .from(schema.documents)
    .where(
      and(
        ne(schema.documents.status, "gebucht"),
        gte(schema.documents.documentDate, wj.von),
        lte(schema.documents.documentDate, wj.bis),
        // Vorlagegrundlagen bleiben `neu` und werden nie gebucht (#3298): Sie halten den Jahresabschluss nicht offen
        sql`${schema.documents.abgelegtAm} is null and not ${inVorlageSql(schema.documents)}`,
      ),
    );
  const unbooked = documents?.n ?? 0;
  const issues: AbschlussHinweis[] = [];
  if (pendingAssets > 0)
    issues.push({ tone: "fehler", text: `AfA ${year} fehlt für ${pendingAssets === 1 ? "eine Anlage" : `${pendingAssets} Anlagen`}.`, afa: true });
  if (fahrzeuge > 0)
    issues.push({ tone: "fehler", text: `Privatnutzung ${year} fehlt für ${fahrzeuge === 1 ? "ein Fahrzeug" : `${fahrzeuge} Fahrzeuge`}.`, afa: true });
  if (unbooked > 0) {
    issues.push({
      tone: "fehler",
      text: `${unbooked === 1 ? "Ein Beleg" : `${unbooked} Belege`} mit Datum in ${year} ${unbooked === 1 ? "ist" : "sind"} noch nicht gebucht.`,
    });
  }
  issues.push(...(await lohnAbschlussHinweise(wj, land, q)));
  return issues;
}

/**
 * § 242 Abs. 1–3 HGB verlangt Eröffnungsbilanz, Bilanz und GuV; § 246 Abs. 1 HGB deren Vollständigkeit:
 * https://www.gesetze-im-internet.de/hgb/__242.html und https://www.gesetze-im-internet.de/hgb/__246.html
 * Haben leitet daraus diese Kontrollen vor seiner Jahressperre ab: offene Vorträge, fehlende Postenzuordnung und
 * ungleiche Bilanzsummen weisen auf einen unvollständigen Abschluss hin. Die Saldenvortragskonten 9000 bis 9009 gleichen
 * sich erst zusammen aus (DATEV trägt Sachkonten, Debitoren und Kreditoren getrennt vor, #2595; offeneVortragskonten in
 * @haben/core). Im DATEV-Abschluss des Archivs bleiben die Kontrollen Hinweise.
 */
export function reportIssues(
  report: Abschluss,
  kontenrahmen: Parameters<typeof accountName>[0],
  tone: AbschlussHinweis["tone"] = "fehler",
): AbschlussHinweis[] {
  const konto = (account: string) => `${account}${accountName(kontenrahmen, account) ? ` ${accountName(kontenrahmen, account)}` : ""}`;
  const offen = "die Eröffnung ist unvollständig oder eine Gegenbuchung fehlt.";
  const { saldenvortrag, einzeln } = offeneVortragskonten(report);
  return [
    ...(report.aktiva === report.passiva ? [] : [{ tone, text: "Aktiva und Passiva stimmen nicht überein." }]),
    ...(saldenvortrag === 0 ? [] : [{ tone, text: `Die Saldenvortragskonten 9000 bis 9009 sind zusammen nicht ausgeglichen; ${offen}` }]),
    ...einzeln.map((k) => ({ tone, text: `Konto ${konto(k.account)} ist nicht ausgeglichen; ${offen}` })),
    ...report.nichtZugeordnet.map((k) => ({
      tone,
      text: `Konto ${konto(k.account)} hat keinen Posten in Bilanz oder GuV und fehlt dort.`,
    })),
  ];
}

async function closingStatus(year: number, q: Db | Tx): Promise<JahresabschlussStatus | null> {
  const [closing] = await q.select().from(schema.yearClosings).where(eq(schema.yearClosings.year, year));
  if (!closing) return null;
  const [now] = await q.execute<{ entries: number; digest: string | null }>(sql`select entries, digest from haben_year_digest(${year})`);
  return { closedAt: closing.closedAt, entries: closing.entries, intact: now?.entries === closing.entries && now.digest === closing.digest };
}

async function ledgerReport(year: number, kontenrahmen: Parameters<typeof accountName>[0], q: Db | Tx = db) {
  const rows = (await saldenliste(await ledgerRangeDerFirma(year, undefined, q), { aufgeloest: true }, q)).filter((r) => r.kontenrahmen === kontenrahmen);
  const report = abschluss(
    kontenrahmen,
    rows.map((r) => ({ account: r.account, saldo: r.saldo })),
  );
  return { report, names: Object.fromEntries(rows.map((r) => [r.account, r.name])) };
}

/** Bilanz, GuV, offene Punkte und Stand des Abschlusses für ein Jahr; nur GmbH und UG */
export async function jahresabschluss(year: number, today: string, q: Db | Tx = db) {
  const company = await loadCompany(q);
  if (gewinnermittlungImJahr(company, year) !== "bilanz")
    return { year, rechtsform: company.rechtsform, bilanzierend: false as const, kapitalgesellschaft: false as const };
  const { report, names } = await ledgerReport(year, company.kontenrahmen, q);
  const status = await closingStatus(year, q);
  const wj = wirtschaftsjahrDerFirma(company, year);
  const yearOver = wj.bis < today;
  const issues: AbschlussHinweis[] = [
    ...(yearOver ? [] : [{ tone: "fehler" as const, text: `Das Jahr ${year} ist noch nicht vorbei.`, laufend: true as const }]),
    ...(status ? [] : await openWork(year, wj, q, company.bundesland)),
    ...reportIssues(report, company.kontenrahmen),
  ];
  return {
    year,
    rechtsform: company.rechtsform,
    bilanzierend: true as const,
    kapitalgesellschaft: isKapitalgesellschaft(company.rechtsform),
    kontenrahmen: company.kontenrahmen,
    /** Bilanzstichtag, letzter Tag des Wirtschaftsjahres */
    stichtag: wj.bis,
    name: company.name,
    report,
    names,
    issues,
    status,
  };
}

/**
 * Schließt das Jahr ab: danach nimmt die Datenbank keine Buchung mit Datum darin mehr an. Nicht umkehrbar.
 * `vorher` bucht in derselben Transaktion, was mit dem Abschluss bestätigt wurde (closeYearMitAfa, #3545). Es läuft vor der
 * Sperre der Audit-Kette, weil Buchungen erst Anlagen und Kostenstellen sperren und dann die Kette.
 */
export async function closeYear(actor: string, year: number, today: string, vorher?: (tx: Tx) => Promise<void>): Promise<JahresabschlussStatus> {
  return withActor(actor, async (tx) => {
    await vorher?.(tx);
    // Dieselbe Sperre wie Buchungen und der Abschluss-Trigger: Nach der Prüfung darf kein Betrag mehr dazwischenkommen.
    await tx.execute(sql`select haben_lock_audit_chain()`);
    const company = await loadCompany(tx);
    if (gewinnermittlungImJahr(company, year) !== "bilanz") throw new AbschlussError("Ein Jahresabschluss setzt Bilanzierung im gewählten Jahr voraus.");
    const wj = wirtschaftsjahrDerFirma(company, year);
    if (wj.bis >= today) throw new AbschlussError(`Das Jahr ${year} ist noch nicht vorbei.`);
    if (await closingStatus(year, tx)) throw new AbschlussError(`Das Jahr ${year} ist bereits abgeschlossen.`);
    const blocking = (await openWork(year, wj, tx, company.bundesland)).filter((i) => i.tone === "fehler");
    const { report } = await ledgerReport(year, company.kontenrahmen, tx);
    blocking.push(...reportIssues(report, company.kontenrahmen));
    if (blocking.length > 0) throw new AbschlussError(`Noch nicht bereit: ${blocking.map((i) => i.text).join(" ")}`);
    await tx.insert(schema.yearClosings).values({ year });
    return (await closingStatus(year, tx))!;
  });
}
