import {
  ACCOUNTS,
  euerZuordnung,
  isExternalSettlementPayment,
  isPrivateAccount,
  istDatevSteuerkonto,
  istForderungskonto,
  istImportGeldkonto,
  kalenderjahr,
  kalenderjahrZeitraum,
  kontoart,
  type Cents,
  type Kontenrahmen,
} from "@haben/core";
import { and, eq, inArray, isNotNull, lt, min, notInArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { bloecke, buchungen, offenerPosten, ohneVorgetrageneUst, type Buchung, type Zeile, zwischenkontoAlsVorsteuer } from "./euer-journal-buchungen.ts";

/*
 * Umsatz- und Vorsteuer in den Buchungen eines übernommenen Journals. Vereinnahmte Umsatzsteuer zählt mit der Zahlung des Kunden (§ 11
 * Abs. 1 Satz 1 EStG, Anleitung zur Anlage EÜR 2026, Zeile 17); wann und wohin eine Kanzlei sie umbucht, ändert nichts.
 */

const saldo = (zeilen: readonly Zeile[]): Cents => zeilen.reduce((summe, z) => summe + z.debit - z.credit, 0);

const mitEuerZeile = (kr: Kontenrahmen, z: Zeile, herkunft: "importZahlung" | "sonst") => euerZuordnung(kr, z.account, herkunft, false, z.taxCode) !== null;

/** Ob sich die Steuerkonten mit einer Zeile in der EÜR gegenseitig aufheben, wie bei „nicht fällig“ (1760, 3810) an „Umsatzsteuer 19 %“ (1776, 3806) */
const nurUmgebucht = ({ kontenrahmen: kr, zeilen }: Buchung): boolean =>
  saldo(zwischenkontoAlsVorsteuer(kr, zeilen).filter((z) => istDatevSteuerkonto(kr, z.account) && mitEuerZeile(kr, z, "importZahlung"))) === 0;

/** Erlös, Aufwand oder ein Weg, auf dem Geld fließt: Geldkonto, Geldtransit, Privatkonto */
const erfolgOderZahlung = (kr: Kontenrahmen, account: string): boolean =>
  kontoart(kr, account) !== "bestand" || istImportGeldkonto(kr, account) || account === ACCOUNTS[kr].geldtransit || isPrivateAccount(kr, account);

/**
 * Ob in einer importierten Buchung jedes Steuerkonto zählt: wenn auf den Geldkonten etwas ein- oder ausgeht, wenn Erlös, Aufwand und
 * Zahlung sich nicht ausgleichen, die Steuer also zu ihnen gehört (etwa beim Verkauf über Geldtransit), und wenn sie nur umgebucht wird,
 * denn dann heben sich beide Seiten auf. Sonst wandert sie in der Bilanz weiter, etwa auf „Verbindlichkeiten aus Steuern“ (1736, 3700),
 * ohne dass etwas gezahlt ist; dann zählen nur die Konten, die auch ohne Zahlung zählen.
 */
export function jedesSteuerkontoZaehlt(b: Buchung): boolean {
  const saldoAuf = (gehoert: typeof erfolgOderZahlung) => saldo(b.zeilen.filter((z) => gehoert(b.kontenrahmen, z.account)));
  return nurUmgebucht(b) || saldoAuf(istImportGeldkonto) !== 0 || saldoAuf(erfolgOderZahlung) !== 0;
}

/** Saldenvortrag mit Umsatzsteuer: ab welchem Jahr er bezahlt ist und ob eine Zahlung ihn nennt */
interface Vortrag {
  mitBezug: boolean;
  jahr: number | undefined;
}

/** Ein Steuerkonto beim Lesen des Journals von vorn, Beträge im Haben positiv */
interface Kontostand {
  jahr: number;
  stand: Cents;
  /** Stand am Ende des Vorjahres, soweit ihn in diesem Jahr noch keine Eröffnung wiederholt hat */
  wiederholbar: Cents;
  /** Vorgetragene Steuer mit dem Jahr, ab dem eine Umbuchung sie auflösen kann */
  vorgetragen: { jahr: number; betrag: Cents }[];
  aufgeloest: Cents;
}

/** Datum der ersten Zahlung mit Zahlungsbezug je vorgetragener Buchung */
async function ersteZahlung(q: Db | Tx, entryIds: string[]): Promise<Map<string, string>> {
  const s = schema.externalImportSettlements;
  const e = schema.journalEntries;
  const original = alias(schema.externalImports, "original_import");
  const zahlung = alias(schema.externalImports, "zahlung_import");
  const result = new Map<string, string>();
  for (const block of bloecke(entryIds))
    for (const r of await q
      .select({ id: original.entryId, datum: min(e.date) })
      .from(s)
      .innerJoin(original, eq(original.id, s.originalImportId))
      .innerJoin(zahlung, eq(zahlung.id, s.paymentImportId))
      .innerJoin(e, eq(e.id, zahlung.entryId))
      .where(inArray(original.entryId, block))
      .groupBy(original.entryId))
      result.set(r.id!, r.datum!);
  return result;
}

/** Buchungen, die ein Konto berühren; über den Index der Konten, nicht über das ganze Journal */
const mitKonto = (q: Db | Tx, konten: string[]) =>
  inArray(
    schema.journalEntries.id,
    q.select({ id: schema.journalLines.entryId }).from(schema.journalLines).where(inArray(schema.journalLines.account, konten)),
  );

const importiert = eq(schema.journalEntries.sourceType, "import");

/** Zahlungen ohne Zahlungsbezug auf diese Forderungen, die älteste zuerst */
async function zahlungenOhneBezug(q: Db | Tx, forderungen: string[]): Promise<Buchung[]> {
  if (forderungen.length === 0) return [];
  const i = schema.externalImports;
  const s = schema.externalImportSettlements;
  const mitBezug = q.select({ id: i.entryId }).from(s).innerJoin(i, eq(i.id, s.paymentImportId)).where(isNotNull(i.entryId));
  const ohneBezug = await buchungen(q, and(importiert, mitKonto(q, [...new Set(forderungen)]), notInArray(schema.journalEntries.id, mitBezug)));
  return ohneBezug.filter((b) => isExternalSettlementPayment(b.kontenrahmen, b.zeilen));
}

const SALDENVORTRAG = Array.from({ length: 10 }, (_, i) => `900${i}`);

/**
 * Saldenvorträge mit Umsatzsteuer auf Konten, die nur mit der Zahlung zählen, je Buchung, und diese Konten. Mit der Forderung vorgetragen
 * gilt die Steuer ab deren erster Zahlung als bezahlt; nennt keine Zahlung den Vortrag, ab der ersten ohne Zahlungsbezug auf dasselbe
 * Konto. Als Saldo des Steuerkontos allein vorgetragen gilt sie sofort als bezahlt: Das Journal sagt nicht, zu welcher Rechnung sie gehört.
 */
async function vortraegeMitSteuer(q: Db | Tx): Promise<{ vortraege: Map<string, Vortrag>; konten: string[] }> {
  const gefunden = (await buchungen(q, and(importiert, mitKonto(q, SALDENVORTRAG)))).flatMap((b) => {
    const kr = b.kontenrahmen;
    const zaehlt = ohneVorgetrageneUst(b);
    const steuer = b.zeilen.filter((z) => !zaehlt.includes(z) && !mitEuerZeile(kr, z, "sonst") && mitEuerZeile(kr, z, "importZahlung"));
    const forderungen = b.zeilen.map((z) => z.account).filter((account) => istForderungskonto(kr, account));
    return steuer.length > 0 ? [{ b, konten: steuer.map((z) => z.account), forderungen }] : [];
  });
  const bezahlt = await ersteZahlung(
    q,
    gefunden.map((v) => v.b.id),
  );
  const ohneBezug = await zahlungenOhneBezug(
    q,
    gefunden.filter((v) => !bezahlt.has(v.b.id)).flatMap((v) => v.forderungen),
  );
  const vortraege = gefunden.map(({ b, forderungen }): [string, Vortrag] => {
    const erste = forderungen.length === 0 ? b : ohneBezug.find((zahlung) => zahlung.zeilen.some((z) => forderungen.includes(z.account)));
    const datum = bezahlt.get(b.id) ?? erste?.date;
    return [b.id, { mitBezug: bezahlt.has(b.id), jahr: datum ? kalenderjahr(datum) : undefined }];
  });
  return { vortraege: new Map(vortraege), konten: [...new Set(gefunden.flatMap((v) => v.konten))] };
}

function kontostand(staende: Map<string, Kontostand>, b: Buchung, account: string): Kontostand {
  const konto = `${b.kontenrahmen}|${account}`;
  const jahr = kalenderjahr(b.date);
  const k = staende.get(konto) ?? { jahr, stand: 0, wiederholbar: 0, vorgetragen: [], aufgeloest: 0 };
  if (k.jahr !== jahr) Object.assign(k, { jahr, wiederholbar: k.stand });
  staende.set(konto, k);
  return k;
}

/** Der Teil von `betrag`, der in `grenze` aufgeht: höchstens so viel und nur mit demselben Vorzeichen */
const hoechstens = (betrag: Cents, grenze: Cents): Cents => (betrag > 0 ? Math.max(0, Math.min(betrag, grenze)) : Math.min(0, Math.max(betrag, grenze)));

/**
 * Steuerzeile einer Buchung gegen den Saldenvortrag. Eine Eröffnung wiederholt den Stand vom Ende des Vorjahres, neu ist nur, was darüber
 * hinausgeht. Im Soll ist es eine Gutschrift oder der Abschluss: Was er ausbucht, ist mit der nächsten Eröffnung wieder neu.
 */
function vortragen(k: Kontostand, { mitBezug, jahr }: Vortrag, betrag: Cents) {
  const wiederholt = hoechstens(betrag, k.wiederholbar);
  k.wiederholbar -= wiederholt;
  k.stand += betrag - wiederholt;
  if (jahr !== undefined) k.vorgetragen.push({ jahr, betrag: mitBezug ? betrag : betrag - wiederholt });
}

/** Löst vorgetragene Steuer auf, höchstens den offenen Teil, der bis zum Ende des Jahres bezahlt ist: So ändert eine spätere Zahlung kein früheres Jahr */
function aufloesen(k: Kontostand, imSoll: Cents): Cents {
  const bezahlt = k.vorgetragen.filter((v) => v.jahr <= k.jahr).reduce((summe, v) => summe + v.betrag, 0);
  const betrag = hoechstens(imSoll, bezahlt - k.aufgeloest);
  k.aufgeloest += betrag;
  return betrag;
}

/**
 * Steuer aus dem Saldenvortrag, die eine Umbuchung in die EÜR bringt, je Buchung als Gegenzeile auf dem vorgetragenen Konto. Die Zahlung
 * einer Rechnung, die nur als Vortrag im Journal steht, zählt nicht (ohneVorgetrageneUst). Bucht die Kanzlei den Erlös nach und die
 * Steuer auf „Umsatzsteuer 19 %“ um, zählt sie deshalb erst dort, nicht schon mit der Zahlung wie bei jeder anderen Rechnung.
 *
 * Die ältesten Umbuchungen eines Kontos lösen zuerst den Vortrag auf. Eine zurückgenommene Umbuchung ändert nichts: Die Steuer ist
 * vereinnahmt.
 */
export async function umgebuchteVortragssteuer(q: Db | Tx, year: number): Promise<Map<string, Zeile[]>> {
  const result = new Map<string, Zeile[]>();
  const { vortraege, konten } = await vortraegeMitSteuer(q);
  if (konten.length === 0) return result;
  const staende = new Map<string, Kontostand>();
  for (const b of await buchungen(q, and(importiert, lt(schema.journalEntries.date, kalenderjahrZeitraum(year + 1).von), mitKonto(q, konten)))) {
    const vortrag = vortraege.get(b.id);
    const umgebucht = !b.zeilen.some((z) => offenerPosten(b.kontenrahmen, z)) && nurUmgebucht(b);
    for (const z of b.zeilen.filter((zeile) => konten.includes(zeile.account))) {
      const k = kontostand(staende, b, z.account);
      if (vortrag) {
        vortragen(k, vortrag, z.credit - z.debit);
        continue;
      }
      k.stand += z.credit - z.debit;
      const betrag = umgebucht ? aufloesen(k, z.debit - z.credit) : 0;
      if (betrag === 0) continue;
      const gegenzeile = { account: z.account, debit: Math.max(-betrag, 0), credit: Math.max(betrag, 0), taxCode: z.taxCode };
      result.set(b.id, [...(result.get(b.id) ?? []), gegenzeile]);
    }
  }
  return result;
}
