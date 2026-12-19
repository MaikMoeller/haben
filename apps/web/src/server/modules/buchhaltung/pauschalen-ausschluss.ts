import { type Cents, type PauschaleArt, pauschaleMonateAusDetails, kalenderjahrZeitraum } from "@haben/core";
import { and, eq, gte, lt } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";

export interface PauschaleZeile {
  // id und reversesId braucht nur die Storno-Auflösung; die reine Rechnung kommt ohne sie aus.
  id?: string;
  art: PauschaleArt;
  date: string;
  amount: Cents;
  details: Record<string, string | number | boolean | number[]>;
  reversesId?: string | null;
}

/** Tagespauschale im Jahr, die mit dem Arbeitszimmer zusammenfällt, und die Monate dazu */
export interface TagespauschaleAusschluss {
  betrag: Cents;
  monate: number[];
}

/**
 * Die Tagespauschale, die im Jahr mit dem Arbeitszimmer zusammenfällt. Nr. 6c Satz 3 sagt „soweit“: Wer den
 * Mittelpunkt nur einen Teil des Jahres hat, verliert die Tagespauschale nur für diese Monate. Ohne Arbeitszimmer
 * gibt es nichts auszuschließen.
 *
 * Die Rechnung steht ohne Datenbank da, damit sie ohne Postgres geprüft werden kann.
 */
export function tagespauschaleAusschlussAus(rows: readonly PauschaleZeile[]): TagespauschaleAusschluss {
  // Ein Storno ist eine eigene Zeile mit reversesId (reversePauschale). Die aufgehobene Buchung zählt damit so
  // wenig wie ihre Gegenzeile; sonst bliebe ein aufgehobenes Arbeitszimmer im Ausschluss stehen.
  const aufgehoben = new Set(rows.flatMap((r) => (r.reversesId ? [r.reversesId] : [])));
  const aktiv = rows.filter((r) => !r.reversesId && !(r.id !== undefined && aufgehoben.has(r.id)));
  const mittelpunkt = new Set(aktiv.filter((r) => r.art === "arbeitszimmer").flatMap((r) => pauschaleMonateAusDetails(r.details)));
  const betragImMonat = aktiv
    .filter((r) => r.art === "homeoffice")
    .reduce((summen, r) => {
      const monat = Number(r.date.slice(5, 7));
      return summen.set(monat, (summen.get(monat) ?? 0) + r.amount);
    }, new Map<number, Cents>());
  // Nur die Monate, die wirklich zusammenfallen: Ein Arbeitszimmer-Monat ohne Tagespauschale nimmt nichts heraus
  // und gehört deshalb nicht in die Liste, die der Hinweis nennt.
  const betroffen = [...betragImMonat].filter(([monat, betrag]) => betrag > 0 && mittelpunkt.has(monat)).sort(([a], [b]) => a - b);
  return { betrag: betroffen.reduce((summe, [, betrag]) => summe + betrag, 0), monate: betroffen.map(([monat]) => monat) };
}

/** Liest die Pauschalen des Jahres und rechnet den Ausschluss */
export async function tagespauschaleAusschluss(year: number): Promise<TagespauschaleAusschluss> {
  const rows = await db
    .select({
      id: schema.pauschalen.id,
      art: schema.pauschalen.art,
      date: schema.pauschalen.date,
      amount: schema.pauschalen.amount,
      details: schema.pauschalen.details,
      reversesId: schema.pauschalen.reversesId,
    })
    .from(schema.pauschalen)
    .where(and(gte(schema.pauschalen.date, kalenderjahrZeitraum(year).von), lt(schema.pauschalen.date, kalenderjahrZeitraum(year + 1).von)));
  return tagespauschaleAusschlussAus(rows);
}

/** Betrag der gebuchten Jahrespauschale eines Jahres nach Storno (0, wenn keine gebucht ist) */
export async function jahrespauschaleBetrag(year: number): Promise<Cents> {
  const rows = await db
    .select({ id: schema.pauschalen.id, amount: schema.pauschalen.amount, reversesId: schema.pauschalen.reversesId })
    .from(schema.pauschalen)
    .where(
      and(
        eq(schema.pauschalen.art, "arbeitszimmer"),
        gte(schema.pauschalen.date, kalenderjahrZeitraum(year).von),
        lt(schema.pauschalen.date, kalenderjahrZeitraum(year + 1).von),
      ),
    );
  const aufgehoben = new Set(rows.flatMap((r) => (r.reversesId ? [r.reversesId] : [])));
  return rows.filter((r) => !r.reversesId && !(r.id !== undefined && aufgehoben.has(r.id))).reduce((sum, r) => sum + r.amount, 0);
}
