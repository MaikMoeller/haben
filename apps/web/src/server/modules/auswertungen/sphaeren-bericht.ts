import {
  addDays,
  guvArt,
  resolveOwnAccount,
  sphaerenAktiv,
  SPHAEREN_ZUORDNUNGEN,
  SPHAEREN_GRUPPEN,
  sphaerenGruppe,
  type Cents,
  type Kontenrahmen,
  type SphaerenGruppe,
} from "@haben/core";
import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { loadOwnAccountParents } from "../eigene-konten/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { listCostCenters } from "../kostenstellen/index.ts";

/*
 * Sphärenbericht (#497): Erträge und Aufwendungen je Sphäre nach Buchungsdatum, aus dem Journal. Die Sphäre steht an der
 * KOST1-Kostenstelle, deren Kennung die Buchungszeile trägt; weil sie ab dem Anlegen fest ist, bleibt eine frühere Buchung
 * in ihrer Sphäre. Neben den vier Sphären stehen der ausdrücklich zugeordnete Sammelposten, Kennungen ohne Sphäre und Zeilen ohne KOST1.
 * Zusammen ergeben sie das Ergebnis der GuV desselben Zeitraums: Ertrag und Aufwand sind die Konten, die abschluss in
 * @haben/core in die GuV stellt, bei eigenen Sachkonten das Konto darüber (wie die Saldenliste, aufgeloest).
 */

const GRUPPEN_NAMEN: Record<SphaerenGruppe, string> = {
  ...SPHAEREN_ZUORDNUNGEN,
  ohneSphaere: "KOST1 ohne Sphäre",
  ohneZuordnung: "Ohne Zuordnung",
};

const EINTRAEGE_JE_SEITE = 50;

export interface SphaerenZeitraum {
  von: string;
  bis: string;
  gruppe?: SphaerenGruppe;
  seite: number;
}

export interface SphaerenSumme {
  ertrag: Cents;
  aufwand: Cents;
  /** Ertrag − Aufwand */
  ergebnis: Cents;
}

type GuvArt = NonNullable<ReturnType<typeof guvArt>>;

/** Ertrag positiv im Haben, Aufwand positiv im Soll */
const betragNachArt = (art: GuvArt, soll: number, haben: number): Cents => (art === "ertrag" ? haben - soll : soll - haben);

const leereSumme = (): SphaerenSumme => ({ ertrag: 0, aufwand: 0, ergebnis: 0 });

function addiere(summe: SphaerenSumme, art: GuvArt, betrag: Cents): void {
  summe[art] += betrag;
  summe.ergebnis += art === "ertrag" ? betrag : -betrag;
}

function zeitraumFilter(von: string, bis: string) {
  const e = schema.journalEntries;
  return and(gte(e.date, von), lt(e.date, addDays(bis, 1)));
}

interface GuvZeile {
  kontenrahmen: Kontenrahmen;
  konto: string;
  code: string | null;
  art: GuvArt;
  betrag: Cents;
}

/** Summen je Kontenrahmen, Konto und KOST1 im Zeitraum, nur Erfolgskonten der GuV */
async function guvZeilen(von: string, bis: string, q: Db | Tx): Promise<GuvZeile[]> {
  const l = schema.journalLines;
  const e = schema.journalEntries;
  const [roh, skr03, skr04] = await Promise.all([
    q
      .select({
        kontenrahmen: e.kontenrahmen,
        konto: l.account,
        code: l.kost1,
        soll: sql<number>`sum(${l.debit})::bigint`.mapWith(Number),
        haben: sql<number>`sum(${l.credit})::bigint`.mapWith(Number),
      })
      .from(l)
      .innerJoin(e, eq(e.id, l.entryId))
      .where(zeitraumFilter(von, bis))
      .groupBy(e.kontenrahmen, l.account, l.kost1),
    loadOwnAccountParents("SKR03", q),
    loadOwnAccountParents("SKR04", q),
  ]);
  const eigeneKonten = { SKR03: skr03, SKR04: skr04 };
  return roh.flatMap(({ kontenrahmen, konto, code, soll, haben }) => {
    const art = guvArt(kontenrahmen, resolveOwnAccount(kontenrahmen, konto, eigeneKonten[kontenrahmen]));
    return art ? [{ kontenrahmen, konto, code, art, betrag: betragNachArt(art, soll, haben) }] : [];
  });
}

/** Einzelne Buchungszeilen einer Gruppe, neueste zuerst, mit Durchstieg zur Buchung */
async function gruppenBuchungen(von: string, bis: string, passende: GuvZeile[], seite: number, q: Db | Tx) {
  const l = schema.journalLines;
  const e = schema.journalEntries;
  const codes = [...new Set(passende.flatMap((z) => (z.code === null ? [] : [z.code])))];
  const ohneCode = passende.some((z) => z.code === null);
  const kennung = or(...(codes.length ? [inArray(l.kost1, codes)] : []), ...(ohneCode ? [isNull(l.kost1)] : []));
  const konten = (["SKR03", "SKR04"] as const).flatMap((rahmen) => {
    const nummern = [...new Set(passende.filter((z) => z.kontenrahmen === rahmen).map((z) => z.konto))];
    return nummern.length ? [and(eq(e.kontenrahmen, rahmen), inArray(l.account, nummern))] : [];
  });
  if (konten.length === 0) return { buchungen: [], weitere: false };
  const arten = new Map(passende.map((z) => [`${z.kontenrahmen}:${z.konto}`, z.art]));
  const zeilen = await q
    .select({
      id: l.id,
      buchungId: e.id,
      datum: e.date,
      text: e.description,
      kontenrahmen: e.kontenrahmen,
      konto: l.account,
      kost1: l.kost1,
      soll: l.debit,
      haben: l.credit,
    })
    .from(l)
    .innerJoin(e, eq(e.id, l.entryId))
    .where(and(zeitraumFilter(von, bis), kennung, or(...konten)))
    .orderBy(desc(e.date), desc(e.createdAt), asc(l.id))
    .limit(EINTRAEGE_JE_SEITE + 1)
    .offset((seite - 1) * EINTRAEGE_JE_SEITE);
  const buchungen = zeilen.slice(0, EINTRAEGE_JE_SEITE).flatMap(({ kontenrahmen, soll, haben, ...zeile }) => {
    const art = arten.get(`${kontenrahmen}:${zeile.konto}`);
    return art ? [{ ...zeile, art, betrag: betragNachArt(art, soll, haben) }] : [];
  });
  return { buchungen, weitere: zeilen.length > EINTRAEGE_JE_SEITE };
}

/** Ertrag, Aufwand und Ergebnis je Sphäre im Zeitraum; mit `gruppe` dazu deren Buchungszeilen */
export async function sphaerenBericht({ von, bis, gruppe, seite }: SphaerenZeitraum, q: Db | Tx = db) {
  if (!sphaerenAktiv(await loadCompany(q))) return null;
  const [zeilen, kostenstellen] = await Promise.all([guvZeilen(von, bis, q), listCostCenters(q)]);
  const sphaereJeKennung = new Map(kostenstellen.flatMap((k) => (k.dimension === "kost1" && k.sphaere ? [[k.code, k.sphaere] as const] : [])));
  const summen = new Map(SPHAEREN_GRUPPEN.map((g) => [g, leereSumme()]));
  const gesamt = leereSumme();
  const mitZeilen = new Set<SphaerenGruppe>();
  for (const zeile of zeilen) {
    const g = sphaerenGruppe(zeile.code, sphaereJeKennung);
    addiere(summen.get(g)!, zeile.art, zeile.betrag);
    addiere(gesamt, zeile.art, zeile.betrag);
    mitZeilen.add(g);
  }
  // Kennungen ohne Sphäre zeigt der Bericht nur, wenn sie gebucht sind: Bei einer Körperschaft mit Sphären sind sie die Ausnahme
  const gruppen = SPHAEREN_GRUPPEN.filter((g) => g !== "ohneSphaere" || mitZeilen.has(g)).map((g) => ({
    gruppe: g,
    name: GRUPPEN_NAMEN[g],
    ...summen.get(g)!,
  }));
  if (gruppe === undefined) return { gruppen, gesamt, buchungen: [], weitere: false };
  const passende = zeilen.filter((z) => sphaerenGruppe(z.code, sphaereJeKennung) === gruppe);
  return { gruppen, gesamt, ...(await gruppenBuchungen(von, bis, passende, seite, q)) };
}
