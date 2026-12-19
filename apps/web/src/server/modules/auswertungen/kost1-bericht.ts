import { addDays, guvArt, resolveOwnAccount, type Cents, type Kontenrahmen } from "@haben/core";
import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { loadOwnAccountParents } from "../eigene-konten/index.ts";

/*
 * Gemeinsames der Berichte je KOST1-Gruppe (Sphären #497, Betriebe #484): Ertrag und Aufwand nach Buchungsdatum aus dem
 * Journal, je Konto und KOST1-Kennung, und die Buchungszeilen einer Gruppe. Ertrag und Aufwand sind die Konten, die abschluss
 * in @haben/core in die GuV stellt, bei eigenen Sachkonten das Konto darüber (wie die Saldenliste, aufgeloest). Welche Gruppe
 * eine Kennung bildet, entscheidet der jeweilige Bericht.
 */

export interface Kost1Summe {
  ertrag: Cents;
  aufwand: Cents;
  /** Ertrag − Aufwand */
  ergebnis: Cents;
}

export const EINTRAEGE_JE_SEITE = 50;

export type GuvArt = NonNullable<ReturnType<typeof guvArt>>;

/** Ertrag positiv im Haben, Aufwand positiv im Soll */
export const betragNachArt = (art: GuvArt, soll: number, haben: number): Cents => (art === "ertrag" ? haben - soll : soll - haben);

export const leereSumme = (): Kost1Summe => ({ ertrag: 0, aufwand: 0, ergebnis: 0 });

export function addiere(summe: Kost1Summe, art: GuvArt, betrag: Cents): void {
  summe[art] += betrag;
  summe.ergebnis += art === "ertrag" ? betrag : -betrag;
}

export function zeitraumFilter(von: string, bis: string) {
  const e = schema.journalEntries;
  return and(gte(e.date, von), lt(e.date, addDays(bis, 1)));
}

export interface GuvZeile {
  kontenrahmen: Kontenrahmen;
  konto: string;
  code: string | null;
  art: GuvArt;
  betrag: Cents;
}

/** Summen je Kontenrahmen, Konto und KOST1 im Zeitraum, nur Erfolgskonten der GuV */
export async function guvZeilen(von: string, bis: string, q: Db | Tx): Promise<GuvZeile[]> {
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
export async function gruppenBuchungen(von: string, bis: string, passende: GuvZeile[], seite: number, q: Db | Tx) {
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
