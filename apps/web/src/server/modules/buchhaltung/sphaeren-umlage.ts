import { gewinnanteile, guvArt, side, resolveOwnAccount, sphaerenAktiv, wirtschaftsjahrZu, type PostingLine } from "@haben/core";
import { and, asc, eq, type SQLWrapper, ne, gte, inArray, isNull, lte, notExists } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { loadOwnAccountParents } from "../eigene-konten/index.ts";
import { listCostCenters } from "../kostenstellen/index.ts";
import { loadCompany, wirtschaftsjahrEinstellung } from "../stammdaten/index.ts";
import { datumGesperrt, post } from "./ledger.ts";
import { datevKostenstellenProblem } from "./datev-kostenstellen.ts";

export const umlageSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(50),
  datum: z.iso.date(),
  ziele: z
    .array(z.object({ code: z.string().min(1).max(36), punkte: z.int().positive().max(10000) }))
    .min(1)
    .max(100),
});

const l = schema.journalLines;
const e = schema.journalEntries;
const umlage = alias(e, "umlage");
const quelle = alias(l, "quelle");
const storno = alias(e, "storno");

// Die Herkunft der manuellen Umbuchung ist die ID der verteilten Journalzeile. Nach einem Storno ist sie wieder frei.
function ohneStorno(q: Db | Tx, id: SQLWrapper) {
  return notExists(q.select({ id: storno.id }).from(storno).where(eq(storno.reversesId, id)));
}

async function offeneKosten(q: Db | Tx, ids: string[], von: string, datum: string) {
  return q
    .select({ id: l.id, konto: l.account, kost1: l.kost1, kost2: l.kost2, soll: l.debit, haben: l.credit, text: e.description, tag: e.date })
    .from(l)
    .innerJoin(e, eq(e.id, l.entryId))
    .where(
      and(
        inArray(l.id, ids),
        ne(l.debit, l.credit),
        // Auch Gutschriften verteilen, aber keine Entlastungszeile einer früheren Umlage.
        notExists(
          q
            .select({ id: quelle.id })
            .from(quelle)
            .where(and(eq(e.sourceType, "manuell"), eq(quelle.id, e.sourceId))),
        ),
        gte(e.date, von),
        lte(e.date, datum),
        isNull(e.reversesId),
        ohneStorno(q, e.id),
        notExists(
          q
            .select({ id: umlage.id })
            .from(umlage)
            .where(and(eq(umlage.sourceType, "manuell"), eq(umlage.sourceId, l.id), isNull(umlage.reversesId), ohneStorno(q, umlage.id))),
        ),
      ),
    )
    .orderBy(asc(e.date), asc(l.id));
}

/** Nur die angezeigte Seite. Beim Buchen werden dieselben Voraussetzungen unter Sperre erneut geprüft. */
export async function umlageAuswahl(ids: string[], datum: string, q: Db | Tx = db) {
  const firma = await loadCompany(q);
  if (!ids.length || !sphaerenAktiv(firma) || (await datumGesperrt(q, firma, datum))) return null;
  const { von } = wirtschaftsjahrZu(datum, wirtschaftsjahrEinstellung(firma));
  const stellen = (await listCostCenters(q)).filter((k) => k.dimension === "kost1");
  const pool = new Set(stellen.filter((k) => k.sphaere === "sammelposten").map((k) => k.code));
  const ziele = stellen.flatMap((k) =>
    k.sphaere && k.sphaere !== "sammelposten" && !k.archivedAt ? [{ code: k.code, name: k.name, sphaere: k.sphaere }] : [],
  );
  const eigene = await loadOwnAccountParents(firma.kontenrahmen, q);
  const kosten = (await offeneKosten(q, ids, von, datum)).filter(
    (k) => k.kost1 && pool.has(k.kost1) && guvArt(firma.kontenrahmen, resolveOwnAccount(firma.kontenrahmen, k.konto, eigene)) === "aufwand",
  );
  return { datum, kosten: kosten.map(({ soll, haben, ...k }) => ({ ...k, betrag: soll - haben })), ziele };
}

type Eingabe = z.infer<typeof umlageSchema>;
type Kosten = NonNullable<Awaited<ReturnType<typeof umlageAuswahl>>>["kosten"][number];

function umbuchung(k: Kosten, { datum, ziele }: Eingabe) {
  const anteile = gewinnanteile(
    k.betrag,
    ziele.map((z) => z.punkte),
  );
  const zeile = (kost1: string | null, betrag: number) => ({ ...side(k.konto, betrag, true, null), kost1, kost2: k.kost2 });
  const lines: PostingLine[] = [zeile(k.kost1, -k.betrag)];
  for (const [i, z] of ziele.entries()) {
    if (anteile[i]) lines.push(zeile(z.code, anteile[i]!));
  }
  return { date: datum, description: `Umlage Sammelposten · ${k.text}`, sourceType: "manuell" as const, sourceId: k.id, lines };
}

export async function bucheUmlage(actor: string, input: Eingabe, heute: string) {
  const daten = umlageSchema.parse(input);
  const { ids, datum, ziele } = daten;
  if (ziele.reduce((s, z) => s + z.punkte, 0) !== 10000 || new Set(ziele.map((z) => z.code)).size !== ziele.length)
    throw new UserError("Verteile genau 100 % auf unterschiedliche Kostenstellen.");
  return withActor(actor, async (tx) => {
    // Feste Reihenfolge bei überlappender Auswahl. Die folgende Abfrage sieht auch eine gerade bestätigte Umlage.
    await tx.select({ id: l.id }).from(l).where(inArray(l.id, ids)).orderBy(asc(l.id)).for("update");
    const firma = await loadCompany(tx);
    const { bis } = wirtschaftsjahrZu(datum, wirtschaftsjahrEinstellung(firma));
    if (datum !== (bis < heute ? bis : heute)) throw new UserError("Das Buchungsdatum hat sich geändert. Lade den Bericht neu.");
    const auswahl = await umlageAuswahl(ids, datum, tx);
    if (!auswahl || auswahl.kosten.length !== ids.length || ziele.some((z) => !auswahl.ziele.some((k) => k.code === z.code)))
      throw new UserError("Kosten oder Zielkostenstellen sind nicht mehr verfügbar. Lade den Bericht neu.");
    for (const k of auswahl.kosten) {
      const buchung = umbuchung(k, daten);
      const problem = datevKostenstellenProblem(firma, buchung);
      if (problem) throw new UserError(problem);
      await post(tx, firma, buchung);
    }
  });
}
