import type { IncomingInvoice } from "@haben/dokumente";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";

/*
 * Bestellnummer (BT-13) und Lieferscheinnummer (BT-16) einer eingegangenen E-Rechnung (#3498). Sie haben keine eigene
 * Spalte: Gelesen werden sie aus `documents.extraction`, wo die E-Rechnung steht, wie sie ausgelesen wurde. Belege aus der
 * KI-Auslesung und von Hand erfasste haben deshalb keine.
 */

/**
 * Längste Nummer, die Haben ausgibt und nach der sich filtern lässt. EN 16931 kennt keine Höchstlänge; 100 Zeichen wie bei
 * den eigenen Rechnungen (rechnungen/order-references.ts)
 */
export const RECHNUNGSREFERENZ_LAENGE = 100;

type Referenz = Extract<keyof IncomingInvoice, "buyerOrderReference" | "despatchAdviceReference">;
export type RechnungsReferenzen = Record<Referenz, string>;

type Bereiche = readonly (readonly [von: number, bis: number])[];

/** Steuerzeichen und Zeilentrenner werden zum Leerzeichen; U+0000 kann in `jsonb` nicht stehen */
const STEUERZEICHEN: Bereiche = [
  [0x01, 0x1f],
  [0x7f, 0x9f],
  [0x2028, 0x2029],
];
/**
 * Unsichtbare Formatzeichen (Unicode Cf) fallen weg: weiches Trennzeichen, Breite null, Schreibrichtung, BOM, Tags. Ein
 * Richtungszeichen zeigte die Nummer sonst verkehrt herum
 */
const UNSICHTBAR: Bereiche = [
  [0xad, 0xad],
  [0x61c, 0x61c],
  [0x180e, 0x180e],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffb],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe007f],
];
/** Leerzeichen am Rand, dieselben wie bei `trim()`, mit dem der Filter seine Eingabe liest */
const RAND = " \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u202f\u205f\u3000";

/** Zeichenklasse für PostgreSQL, z. B. `[\U00000001-\U0000001f]` */
const klasseSql = (bereiche: Bereiche) => {
  const zeichen = (code: number) => `\\U${code.toString(16).padStart(8, "0")}`;
  return sql.raw(`'[${bereiche.map(([von, bis]) => `${zeichen(von)}-${zeichen(bis)}`).join("")}]+'`);
};

/** Was eine Nummer nach `rechnungsReferenzSql` nie enthält, lehnt der Filter ab */
export const RECHNUNGSREFERENZ_ZEICHEN = new RegExp(
  `^[^\\p{Cc}${[...STEUERZEICHEN, ...UNSICHTBAR].map(([von, bis]) => `\\u{${von.toString(16)}}-\\u{${bis.toString(16)}}`).join("")}]*$`,
  "u",
);

/**
 * Die eine Regel für Einzelansicht und Filter, damit der Filter findet, was der Beleg nennt; leer = keine. Der Wert kommt aus
 * der Datei eines Dritten: Es zählen die ersten 100 Zeichen, bereinigt um Steuerzeichen, Unsichtbares und Leerzeichen am Rand
 */
export const rechnungsReferenzSql = (feld: Referenz) => {
  const d = schema.documents;
  const anfang = sql`left(${d.extraction} ->> ${sql.raw(`'${feld}'`)}, ${sql.raw(String(RECHNUNGSREFERENZ_LAENGE))})`;
  const einzeilig = sql`regexp_replace(${anfang}, ${klasseSql(STEUERZEICHEN)}, ' ', 'g')`;
  const sichtbar = sql`regexp_replace(${einzeilig}, ${klasseSql(UNSICHTBAR)}, '', 'g')`;
  return sql<string>`case when ${d.extractedBy} in ('zugferd', 'xrechnung') then coalesce(btrim(${sichtbar}, ${RAND}), '') else '' end`;
};

/** Beide Nummern eines Belegs, für die Belegseite und die REST-API */
export async function rechnungsReferenzen(id: string): Promise<RechnungsReferenzen> {
  const [zeile] = await db
    .select({
      buyerOrderReference: rechnungsReferenzSql("buyerOrderReference"),
      despatchAdviceReference: rechnungsReferenzSql("despatchAdviceReference"),
    })
    .from(schema.documents)
    .where(eq(schema.documents.id, id));
  return zeile ?? { buyerOrderReference: "", despatchAdviceReference: "" };
}
