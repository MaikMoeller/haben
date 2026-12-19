import { addDays, EXPENSE_CATEGORIES, postenOf, resolveOwnAccount, type Kontenrahmen } from "@haben/core";
import { and, asc, desc, eq, gte, inArray, isNull, lt, ne, not, or, sql } from "drizzle-orm";
import { belegKategorieSql } from "../../db/beleg-kategorie.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { listCostCenters } from "../kostenstellen/index.ts";
import { loadOwnAccountParents } from "../eigene-konten/index.ts";
import { kostenstellenEuer } from "./kostenstellen-euer.ts";

const KOSTEN_POSTEN = new Set(["materialaufwand", "personalaufwand", "abschreibungen", "sonstigeAufwendungen"]);
const ERTRAGS_POSTEN = new Set(["umsatzerloese", "sonstigeErtraege"]);
const EINTRAEGE_JE_SEITE = 50;

export interface KostenstellenZeitraum {
  von: string;
  bis: string;
  kostenstelle?: string;
  seite: number;
  dimension?: "kost1" | "kost2";
  modus?: "buchung" | "euer";
}

type Gruppe = { code: string | null; betrag: number; ertrag: number };
type Gruppenwert = Omit<Gruppe, "code">;

function gruppenNachKostenstelle(werte: Gruppe[], stammdaten: Awaited<ReturnType<typeof listCostCenters>>, dimension: "kost1" | "kost2") {
  const stamm = stammdaten.filter((k) => k.dimension === dimension);
  const namen = new Map(stamm.map((k) => [k.code, k.name]));
  const leer = () => ({ betrag: 0, ertrag: 0 });
  const summen = new Map<string | null, Gruppenwert>([[null, leer()]]);
  for (const k of stamm) if (!k.archivedAt) summen.set(k.code, leer());
  for (const { code, betrag, ertrag } of werte) {
    const gruppe = summen.get(code) ?? leer();
    gruppe.betrag += betrag;
    gruppe.ertrag += ertrag;
    summen.set(code, gruppe);
  }
  return [...summen]
    .map(([code, summe]) => ({ code, name: code === null ? "Ohne Kostenstelle" : (namen.get(code) ?? code), ...summe }))
    .sort((a, b) => (a.code ?? "").localeCompare(b.code ?? "", "de"));
}

async function nachEuer({ von, bis, kostenstelle, seite }: KostenstellenZeitraum, dimension: "kost1" | "kost2", q: Db | Tx) {
  const [zeilen, stammdaten] = await Promise.all([kostenstellenEuer(von, bis, dimension, q), listCostCenters(q)]);
  const gruppen = gruppenNachKostenstelle(
    zeilen.map(({ art, betrag, code }) => ({ code, betrag: art === "ausgabe" ? betrag : 0, ertrag: art === "einnahme" ? betrag : 0 })),
    stammdaten,
    dimension,
  );
  if (kostenstelle === undefined) return { gruppen, buchungen: [], weitere: false };
  const code = kostenstelle || null;
  const offset = (seite - 1) * EINTRAEGE_JE_SEITE;
  const passende = zeilen.filter((z) => z.code === code).sort((a, b) => (b.datum ?? "").localeCompare(a.datum ?? ""));
  const buchungen = passende.slice(offset, offset + EINTRAEGE_JE_SEITE).map((z, i) => {
    const saldo = z.art === "ausgabe" ? z.betrag : -z.betrag;
    return { ...z, id: `euer-${offset + i}`, soll: Math.max(saldo, 0), haben: Math.max(-saldo, 0) };
  });
  return { gruppen, buchungen, weitere: passende.length > offset + EINTRAEGE_JE_SEITE };
}

/** 0480/0670 ist bei Kategorie „Hardware“ direkter GWG-Aufwand, bei einer Anlage dagegen Bestandskonto (wie journal-euer.ts). */
function kostenFilter(von: string, bis: string) {
  const l = schema.journalLines;
  const e = schema.journalEntries;
  const gwgKonto = or(
    and(eq(e.kontenrahmen, "SKR03"), eq(l.account, EXPENSE_CATEGORIES.hardware.SKR03)),
    and(eq(e.kontenrahmen, "SKR04"), eq(l.account, EXPENSE_CATEGORIES.hardware.SKR04)),
  );
  const istAnlageBeleg = sql`exists (select 1 from ${schema.documents} d where d.id = ${e.sourceId} and ${belegKategorieSql(sql`d.id`, sql`d.category`)} = 'anlage')`;
  const ohneAnlageGwg = or(not(gwgKonto!), and(ne(e.sourceType, "asset"), or(ne(e.sourceType, "document"), not(istAnlageBeleg))));
  return and(gte(e.date, von), lt(e.date, addDays(bis, 1)), ne(e.sourceType, "eroeffnung"), ohneAnlageGwg);
}

function erfolgsart(kontenrahmen: Kontenrahmen, sachkonto: string): "betrag" | "ertrag" | null {
  const posten = postenOf(kontenrahmen, sachkonto) ?? "";
  if (sachkonto === EXPENSE_CATEGORIES.kfzSteuer[kontenrahmen] || sachkonto === EXPENSE_CATEGORIES.hardware[kontenrahmen] || KOSTEN_POSTEN.has(posten)) {
    return "betrag";
  }
  return ERTRAGS_POSTEN.has(posten) ? "ertrag" : null;
}

/** Aufwands- und Ertragsbuchungen je Kostenstelle und Buchungstag, auch Korrekturen und unzugeordnete Buchungen. */
export async function kostenstellenBericht(zeitraum: KostenstellenZeitraum, q: Db | Tx = db) {
  const { von, bis, kostenstelle, seite, dimension = "kost1", modus = "buchung" } = zeitraum;
  if (modus === "euer") return nachEuer(zeitraum, dimension, q);
  const l = schema.journalLines;
  const e = schema.journalEntries;
  const kennung = l[dimension];
  const kosten = kostenFilter(von, bis);
  const [roh, stammdaten, skr03, skr04] = await Promise.all([
    q
      .select({ kontenrahmen: e.kontenrahmen, konto: l.account, code: kennung, betrag: sql<number>`sum(${l.debit} - ${l.credit})`.mapWith(Number) })
      .from(l)
      .innerJoin(e, eq(e.id, l.entryId))
      .where(kosten)
      .groupBy(e.kontenrahmen, l.account, kennung),
    listCostCenters(q),
    loadOwnAccountParents("SKR03", q),
    loadOwnAccountParents("SKR04", q),
  ]);
  const eigeneKonten = { SKR03: skr03, SKR04: skr04 };
  const erhebliche = roh.flatMap((zeile) => {
    const { kontenrahmen, konto } = zeile;
    const art = erfolgsart(kontenrahmen, resolveOwnAccount(kontenrahmen, konto, eigeneKonten[kontenrahmen]));
    return art ? [{ ...zeile, art }] : [];
  });
  const gruppen = gruppenNachKostenstelle(
    erhebliche.map(({ code, betrag, art }) => ({ code, betrag: art === "betrag" ? betrag : 0, ertrag: art === "ertrag" ? -betrag : 0 })),
    stammdaten,
    dimension,
  );
  if (kostenstelle === undefined) return { gruppen, buchungen: [], weitere: false };

  const code = kostenstelle === "" ? null : kostenstelle;
  const passende = erhebliche.filter((r) => r.code === code);
  const konten = (["SKR03", "SKR04"] as const).flatMap((rahmen) => {
    const nummern = passende.filter((r) => r.kontenrahmen === rahmen).map((r) => r.konto);
    return nummern.length ? [and(eq(e.kontenrahmen, rahmen), inArray(l.account, nummern))] : [];
  });
  if (konten.length === 0) return { gruppen, buchungen: [], weitere: false };
  const buchungen = await q
    .select({ id: l.id, buchungId: e.id, datum: e.date, text: e.description, konto: l.account, soll: l.debit, haben: l.credit })
    .from(l)
    .innerJoin(e, eq(e.id, l.entryId))
    .where(and(kosten, code === null ? isNull(kennung) : eq(kennung, code), or(...konten)))
    .orderBy(desc(e.date), desc(e.createdAt), asc(l.id))
    .limit(EINTRAEGE_JE_SEITE + 1)
    .offset((seite - 1) * EINTRAEGE_JE_SEITE);
  return {
    gruppen,
    buchungen: buchungen.slice(0, EINTRAEGE_JE_SEITE).map((b) => ({ ...b, buchungsdatum: b.datum, belegId: null })),
    weitere: buchungen.length > EINTRAEGE_JE_SEITE,
  };
}
