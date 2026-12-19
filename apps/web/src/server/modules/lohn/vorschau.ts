import {
  type Bundesland,
  einzugsstelle,
  LOHN_KONTEN,
  monatsgrenzen,
  type Cents,
  type LohnAnteil,
  type LohnLauf,
  type LohnLuecke,
  type LstaTurnus,
  kalenderjahr,
} from "@haben/core";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { gebuchteAbrechnungen, lohnverbindlichkeitSaldo } from "./buchung.ts";
import { turnusDesJahres } from "./anmeldung-turnus.ts";
import { hasEmployees, payslipMitarbeiter } from "./employees.ts";
import { berechne, ohneAlteEntwuerfe } from "./payroll.ts";

/*
 * Lohn für die Liquiditätsvorschau (#1381): neutrale Daten ohne Namen, die `lohnPosten` und `lohnAbgabenPosten` in
 * @haben/core zu Posten machen: Auszahlung, Lohnsteuer und Beiträge je Abrechnung, die Salden der drei
 * Verbindlichkeitskonten und der Anmeldungszeitraum der Lohnsteuer je Jahr.
 */

/**
 * Für den Schalter „Lohn in der Liquiditätsvorschau“: `festgeschrieben`, wenn mindestens eine nicht stornierte Abrechnung
 * festgeschrieben ist (dann rechnet die Firma den Lohn in Haben ab); `mitarbeiter`, wenn es welche gibt
 */
export async function lohnStand(): Promise<{ festgeschrieben: boolean; mitarbeiter: boolean }> {
  const [[festgeschrieben], mitarbeiter] = await Promise.all([
    db
      .select({ id: schema.payslips.id })
      .from(schema.payslips)
      .leftJoin(schema.payslipCancellations, eq(schema.payslipCancellations.payslipId, schema.payslips.id))
      .where(and(isNotNull(schema.payslips.lockedAt), isNull(schema.payslipCancellations.id)))
      .limit(1),
    hasEmployees(),
  ]);
  return { festgeschrieben: festgeschrieben !== undefined, mitarbeiter };
}

export interface LohnVorschau {
  /** Saldo der Lohnverbindlichkeit (SKR03 1740, SKR04 3720), Haben − Soll */
  saldo: Cents;
  /** Saldo der Verbindlichkeiten aus Lohn- und Kirchensteuer (SKR03 1741, SKR04 3730) */
  saldoLohnsteuer: Cents;
  /** Saldo der Verbindlichkeiten im Rahmen der sozialen Sicherheit (SKR03 1742, SKR04 3740) */
  saldoSozialversicherung: Cents;
  /** Anmeldungszeitraum der Lohnsteuer je Jahr, wie ihn die Lohnsteuer-Anmeldung nimmt */
  lstTurnus: Record<number, LstaTurnus>;
  laeufe: LohnLauf[];
  anteile: LohnAnteil[];
  luecken: LohnLuecke[];
}

const nummer = (jahr: number, monat: number) => jahr * 12 + monat - 1;

/** Jahr und Monat vom Vormonat von `heute` bis zum Monat von `bis` */
function monate(heute: string, bis: string): { jahr: number; monat: number }[] {
  const liste: { jahr: number; monat: number }[] = [];
  const ende = nummer(kalenderjahr(bis), Number(bis.slice(5, 7)));
  for (let n = nummer(kalenderjahr(heute), Number(heute.slice(5, 7))) - 1; n <= ende; n++) liste.push({ jahr: Math.floor(n / 12), monat: (n % 12) + 1 });
  return liste;
}

/**
 * Anmeldungszeitraum je Jahr, in das ein offener Zahltag fallen kann: vom Vorjahr von heute (Lohn im Dezember, Frist im
 * Januar) bis zum Ende des Horizonts; ein späterer Zahltag hat seine Frist erst danach. Ältere Zeiträume sind längst
 * fällig; für sie gilt monatlich.
 */
async function turnusJe(heute: string, bis: string): Promise<Record<number, LstaTurnus>> {
  const turnus: Record<number, LstaTurnus> = {};
  // Nacheinander: jede Abfrage stellt mehrere, gleichzeitig belegten sie den Pool
  for (let jahr = kalenderjahr(heute) - 1; jahr <= kalenderjahr(bis); jahr++) turnus[jahr] = (await turnusDesJahres(jahr)).turnus;
  return turnus;
}

/** Nicht stornierte Abrechnungen mit dem, was die Vorschau braucht; ohne Namen und PDF */
function abrechnungenOhneStorno() {
  const p = schema.payslips;
  return db
    .select({
      id: p.id,
      employeeId: p.employeeId,
      jahr: p.year,
      monat: p.month,
      zahltag: p.zahltag,
      auszahlung: p.auszahlung,
      lohnsteuer: sql<number>`${p.lohnsteuer} + ${p.soli} + ${p.kirchensteuer}`.mapWith(Number),
      sozialversicherung: sql<number>`${p.svArbeitnehmer} + ${p.svArbeitgeber}`.mapWith(Number),
      mitarbeiter: p.mitarbeiter,
      brutto: p.brutto,
      monatsgehalt: sql<number>`(${p.mitarbeiter} -> 'lohn' ->> 'monatsgehalt')::bigint`.mapWith(Number),
      festgeschrieben: sql<boolean>`${p.lockedAt} is not null`,
    })
    .from(p)
    .leftJoin(schema.payslipCancellations, eq(schema.payslipCancellations.payslipId, p.id))
    .where(and(isNull(schema.payslipCancellations.id), ohneAlteEntwuerfe()));
}

type Abrechnung = Awaited<ReturnType<typeof abrechnungenOhneStorno>>[number];
type Mitarbeiter = typeof schema.employees.$inferSelect;

/**
 * Ein ganzer Monat ohne Abrechnung: aus den Stammdaten gerechnet, sonst die letzte Abrechnung mit dem regulären
 * Monatsgehalt fortgeschrieben (eine mit anderem Entgelt, etwa einer Einmalzahlung, nicht), sonst eine Lücke
 */
function ohneAbrechnung(e: Mitarbeiter, jahr: number, monat: number, abrechnungen: Abrechnung[], land: Bundesland | null): LohnAnteil | LohnLuecke {
  const stelle = einzugsstelle(payslipMitarbeiter(e));
  if (e.art === "beschaeftigt") return { jahr, monat, grund: "unbekannt", einzugsstelle: stelle };
  const r = land ? berechne(e, jahr, monat, land) : null;
  if (r?.ok) {
    const lohnsteuer = r.lohnsteuer + r.soli + r.kirchensteuer;
    return {
      jahr,
      monat,
      betrag: r.auszahlung,
      herkunft: "gerechnet",
      lohnsteuer,
      sozialversicherung: r.sv.arbeitnehmer + r.sv.arbeitgeber,
      einzugsstelle: stelle,
    };
  }
  const letzte = abrechnungen
    .filter(
      (a) => a.employeeId === e.id && a.mitarbeiter.lohn.art !== "beschaeftigt" && a.brutto === a.monatsgehalt && nummer(a.jahr, a.monat) < nummer(jahr, monat),
    )
    .sort((a, b) => nummer(b.jahr, b.monat) - nummer(a.jahr, a.monat))[0];
  if (!letzte) return { jahr, monat, grund: "unbekannt", einzugsstelle: stelle };
  const { auszahlung: betrag, lohnsteuer, sozialversicherung } = letzte;
  return { jahr, monat, betrag, herkunft: "fortgeschrieben", lohnsteuer, sozialversicherung, einzugsstelle: stelle };
}

/**
 * Was die Vorschau bis `bis` braucht: alle nicht stornierten Abrechnungen (gebuchte für die Zuordnung der Salden), die
 * Läufe und für die Monate vom Vormonat bis zum Ende des Horizonts je Beschäftigtem ohne Abrechnung den Betrag aus den
 * Stammdaten (`ohneAbrechnung`). Welcher Monat in den Horizont fällt, entscheiden erst Zahltag und Termine im Kern.
 */
export async function lohnVorschau(heute: string, bis: string): Promise<LohnVorschau> {
  const company = await loadCompany();
  const konten = LOHN_KONTEN[company.kontenrahmen];
  const saldo = await lohnverbindlichkeitSaldo(db, konten.verbLohn, company.kontenrahmen);
  const saldoLohnsteuer = await lohnverbindlichkeitSaldo(db, konten.verbLohnsteuer, company.kontenrahmen);
  const saldoSozialversicherung = await lohnverbindlichkeitSaldo(db, konten.verbSv, company.kontenrahmen);
  const [laeufe, abrechnungen, employees] = await Promise.all([
    db.select({ jahr: schema.payrollRuns.year, monat: schema.payrollRuns.month, zahltag: schema.payrollRuns.zahltag }).from(schema.payrollRuns),
    abrechnungenOhneStorno(),
    db.select().from(schema.employees),
  ]);
  const gebucht = await gebuchteAbrechnungen(abrechnungen.filter((a) => a.festgeschrieben).map((a) => a.id));

  const anteile: LohnAnteil[] = abrechnungen.map((a) => ({
    jahr: a.jahr,
    monat: a.monat,
    betrag: a.auszahlung,
    herkunft: gebucht.has(a.id) ? "gebucht" : a.festgeschrieben ? "festgeschrieben" : "entwurf",
    zahltag: a.zahltag,
    lohnsteuer: a.lohnsteuer,
    sozialversicherung: a.sozialversicherung,
    // Bereits gebuchte Beiträge bleiben der damaligen Krankenkasse zugeordnet.
    einzugsstelle:
      a.mitarbeiter.lohn.art === "beschaeftigt"
        ? { art: "krankenkasse", name: a.mitarbeiter.krankenkasse, betriebsnummer: a.mitarbeiter.krankenkasseBetriebsnummer }
        : einzugsstelle(a.mitarbeiter),
  }));
  const luecken: LohnLuecke[] = [];
  for (const { jahr, monat } of monate(heute, bis)) {
    const { erster, letzter } = monatsgrenzen(jahr, monat);
    for (const e of employees) {
      if (e.eintritt > letzter || (e.austritt !== null && e.austritt < erster)) continue;
      if (abrechnungen.some((a) => a.employeeId === e.id && a.jahr === jahr && a.monat === monat)) continue;
      if (e.eintritt > erster || (e.austritt !== null && e.austritt < letzter)) {
        luecken.push({ jahr, monat, grund: "teilmonat", einzugsstelle: einzugsstelle(payslipMitarbeiter(e)) });
        continue;
      }
      const ergebnis = ohneAbrechnung(e, jahr, monat, abrechnungen, company.bundesland);
      if ("grund" in ergebnis) luecken.push(ergebnis);
      else anteile.push(ergebnis);
    }
  }
  // Eine Sonderzahlung (mehr als das Monatsgehalt) im selben Monat des Vorjahres kommt womöglich wieder; abgerechnet zählt sie schon
  const sonder = (jahr: number, monat: number) => abrechnungen.some((a) => a.jahr === jahr && a.monat === monat && a.brutto > a.monatsgehalt);
  for (const { jahr, monat } of monate(heute, bis)) {
    if (sonder(jahr - 1, monat) && !sonder(jahr, monat)) luecken.push({ jahr, monat, grund: "sonderzahlung" });
  }
  return { saldo, saldoLohnsteuer, saldoSozialversicherung, lstTurnus: await turnusJe(heute, bis), laeufe, anteile, luecken };
}
