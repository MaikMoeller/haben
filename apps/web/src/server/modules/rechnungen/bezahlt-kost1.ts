// Das Bezahlte einer Rechnung mit Korrekturen je Satz und KOST1, für ihre Umbuchungen (#4268)

import {
  type BasisPoints,
  type Kost1JeSatz,
  type Kost1Teil,
  kost1AlsGewichte,
  kost1Anteile,
  kost1Ausgleich,
  kost1Geteilt,
  kost1Negiert,
  kost1Summe,
  kost1WieRest,
  type TaxShare,
} from "@haben/core";
import { sql, type SQL } from "drizzle-orm";
import type { Db, Tx } from "../../db/index.ts";
import { advancePayments } from "./advance-payments.ts";
import type { Kette } from "./advance-vat-kette.ts";
import type { ManagedAdvancePlan } from "./advance-vat-plan.ts";
import { abgegrenzteAusbuchung } from "./bilanz-kost1.ts";
import { gebuchteAusbuchungen, gebuchteUmbuchungen } from "./kost1-gebucht.ts";
import { ausbuchungKost1, gewichteNachVerrechnungen } from "./rechnung-kost1.ts";

export const minus = (stand: Kost1JeSatz) => kost1Negiert(stand)!;

/** Anteile je Satz zusammengezählt */
export const zusammen = (shares: readonly TaxShare[]) =>
  kost1Anteile(kost1Summe(...shares.map(({ rate, base, tax }) => new Map([[rate, [{ kost1: null, base, tax }]]]))));

/** Skonto und Forderungsausfall je KOST1 zu 19 % und 7 % (`welche` wie bei gebuchteAusbuchungen), auch wenn ihre Buchung erst nach der Umbuchung folgt */
export async function ausbuchungen(q: Db | Tx, welche: SQL): Promise<Kost1JeSatz> {
  const offen = await q.execute<{ invoice_id: string; tax_shares: TaxShare[] | null; reverses_id: string | null }>(sql`
    select w.invoice_id, w.tax_shares, w.reverses_id from write_offs w
     where ${welche} and w.kind <> 'kursdifferenz'
       and not exists (select 1 from journal_entries e where e.source_type = 'ausbuchung' and e.source_id = w.id)`);
  const staende = [await gebuchteAusbuchungen(q, welche)];
  for (const { invoice_id, tax_shares, reverses_id } of offen) {
    const teile = reverses_id
      ? minus(await gebuchteAusbuchungen(q, sql`id = ${reverses_id}`))
      : await ausbuchungKost1(q, invoice_id, [], tax_shares ?? [], false);
    if (teile) staende.push(teile);
  }
  return kost1Summe(...staende);
}

/** Zu 0 % hat eine Ausbuchung keine Steuerzeile mit KOST1; dieser Teil ist darum gerechnet (abgegrenzteAusbuchung, #4280) */
export const mitNullsatz = (gebucht: Kost1JeSatz, gerechnet: Kost1JeSatz): Kost1JeSatz =>
  new Map([...gebucht, ...[...gerechnet].filter(([rate]) => rate === 0)]);

type Zahlung = Awaited<ReturnType<typeof advancePayments>>[number];

/**
 * Wie gebucht. Fällt mit einer Zahlung der Rest aus (gleicher Zeitpunkt), zählt er vor ihr: Mit ihr ist die Rechnung erledigt, und
 * bei jeder KOST1 bleibt, was ihr nach den Korrekturen und ihm zusteht.
 */
const nachZeit = (a: { kind: string; createdAt: number }, b: { kind: string; createdAt: number }) =>
  a.createdAt - b.createdAt || Number(a.kind === "payment") - Number(b.kind === "payment");

/** Rechnung samt den Korrekturen und Stornos, die zu einem Zeitpunkt (ms) schon festgeschrieben waren, bei 0 ohne sie; `belege` in dieser Reihenfolge */
const belegeBis =
  ({ korrekturen }: Kette, [rechnung, ...weitere]: readonly Kost1JeSatz[]) =>
  (bis: number): Kost1JeSatz[] => [rechnung!, ...weitere.filter((_, i) => Number(korrekturen[i]!.lockedAt ?? Number.POSITIVE_INFINITY) <= bis)];

/** Zu einer Zahlung die Erlöse ihres Belegs nach den Verrechnungen, die es da schon gab: je Stand der Verrechnungen eine Abfrage */
function erloeseBeiZahlung(q: Db | Tx, zeilen: readonly Zahlung[]) {
  const verrechnet = zeilen.filter(({ kind }) => kind === "settlement").map(({ createdAt }) => createdAt);
  const bekannt = new Map<string, ReturnType<typeof gewichteNachVerrechnungen>>();
  return ({ invoiceId, createdAt }: Zahlung) => {
    const bis = Math.max(0, ...verrechnet.filter((zeit) => zeit <= createdAt));
    const stand = `${invoiceId} ${bis}`;
    const erloese = bekannt.get(stand) ?? gewichteNachVerrechnungen(q, invoiceId, { bis });
    bekannt.set(stand, erloese);
    return erloese;
  };
}

/** Das Bezahlte je Beleg vor und nach einer Zeile */
interface Verlauf {
  vorher: ReadonlyMap<string, Kost1JeSatz>;
  nachher: ReadonlyMap<string, Kost1JeSatz>;
}

/**
 * Nimmt eine aufgehobene Zeile aus dem Bezahlten je Beleg. Hat sich dort seitdem nichts geändert, gilt wieder der Stand davor, samt dem,
 * was sie umverteilt hat. Sonst haben spätere Zeilen auf ihr aufgebaut: Dann geht die Zahlung im Verhältnis dessen ab, was jetzt da ist.
 * Bleibt auf dem Beleg nichts bezahlt, ist auch nichts umverteilt.
 */
function nimmZurueck(bezahlt: Map<string, Kost1JeSatz>, { invoiceId, kind, shares }: Zahlung, { vorher, nachher }: Verlauf) {
  const geaendert = [...nachher.keys()].filter((id) => nachher.get(id) !== vorher.get(id));
  if (geaendert.every((id) => bezahlt.get(id) === nachher.get(id))) {
    for (const id of geaendert) bezahlt.set(id, vorher.get(id) ?? new Map());
    return;
  }
  if (kind !== "payment") return;
  const jetzt = bezahlt.get(invoiceId) ?? new Map();
  const danach = zusammen([...kost1Anteile(jetzt), ...shares]);
  if (danach.every(({ base, tax }) => base === 0 && tax === 0)) {
    bezahlt.set(invoiceId, new Map());
    return;
  }
  const ihrTeil = kost1Summe(nachher.get(invoiceId) ?? new Map(), minus(vorher.get(invoiceId) ?? new Map()));
  const teilbar = new Set(kost1Anteile(jetzt).flatMap(({ rate, base }) => (base === 0 ? [] : [rate])));
  const bleibt = danach.filter(({ rate }) => teilbar.has(rate));
  bezahlt.set(invoiceId, new Map([...kost1Summe(jetzt, minus(ihrTeil)), ...kost1Geteilt(bleibt, kost1AlsGewichte(jetzt))]));
}

/**
 * Das Bezahlte einer Rechnung je KOST1. `ohneKost1`: die Sätze, zu denen einer Position ohne KOST1 je etwas zugefallen ist, auch wenn
 * jeder Erlös des Satzes eine trägt (kost1Ausgleich). Was dort ohne KOST1 gebucht ist, ist darum kein Altbestand.
 */
interface Bezahltes {
  bezahlt: Kost1JeSatz;
  ohneKost1: Kost1JeSatz;
}

/**
 * Zahlungen je KOST1, Zeile für Zeile verteilt: Eine Zahlung verteilt zusammen mit den Ausbuchungen alles, was bis dahin auf ihrem Beleg
 * erfasst ist, nach den Erlösen, die bei ihr galten, eine Erstattung auf ein Storno nach dem, was die stornierte Rechnung bekommen hat.
 * Eine Verrechnung oder ihre Aufhebung wirkt erst auf die nächste Zahlung. Ist nach einer Zeile oder Korrektur ein Satz oder alles
 * erledigt, auch vor der Verrechnung, steht bei jeder KOST1, was ihr zusteht (kost1WieRest, kost1Ausgleich). Was das umverteilt, gehört zur
 * Rechnung: Deren Storno erstattet danach. Eine Ausbuchung teilt sich selbst (ausbuchungKost1, bei Bilanzierung und zu 0 % abgegrenzteAusbuchung).
 */
export async function vereinnahmt(q: Db | Tx, { abgegrenzt }: ManagedAdvancePlan, kette: Kette, belegteErloese: readonly Kost1JeSatz[]): Promise<Bezahltes> {
  const belegeBisher = belegeBis(kette, belegteErloese);
  const belege = new Map(kette.invoices.map((i) => [i.id, i]));
  // Ein Ersatz führt die Zahlungen der ersetzten Rechnung weiter (invoicePaymentGroups), und verrechnet wird mit ihm
  const ersetzt = new Set(kette.invoices.map((i) => i.replacesInvoiceId));
  const rechnung = kette.invoices.find((i) => i.kind === "rechnung" && !ersetzt.has(i.id)) ?? kette.original;
  const empfaenger = (id: string) => (belege.get(id)?.kind === "rechnung" ? rechnung.id : id);
  const zahlungen = await advancePayments([...belege.keys()], q, "plan");
  const zeilen = zahlungen.map((zahlung) => ({ ...zahlung, invoiceId: empfaenger(zahlung.invoiceId) }));
  const erloese = erloeseBeiZahlung(q, zeilen);

  const bezahlt = new Map<string, Kost1JeSatz>();
  const ohneKost1 = new Map<BasisPoints, readonly Kost1Teil[]>();
  const ausgebucht = new Map<string, { beleg: string; teil: Kost1JeSatz }>();
  const ausbuchungenAuf = (beleg?: string) => kost1Summe(...[...ausgebucht.values()].filter((a) => !beleg || a.beleg === beleg).map((a) => a.teil));
  const dazu = (beleg: string, teil: Kost1JeSatz) => bezahlt.set(beleg, kost1Summe(bezahlt.get(beleg) ?? new Map(), teil));

  const zahle = async (zahlung: Zahlung) => {
    const { kind, correctsId } = belege.get(zahlung.invoiceId)!;
    const storniert = kind === "storno" && correctsId ? bezahlt.get(empfaenger(correctsId)) : undefined;
    const gewichte = storniert ? kost1AlsGewichte(storniert) : await erloese(zahlung);
    const bisher = kost1Summe(bezahlt.get(zahlung.invoiceId) ?? new Map(), ausbuchungenAuf(zahlung.invoiceId));
    dazu(zahlung.invoiceId, kost1Summe(kost1Geteilt(zusammen([...kost1Anteile(bisher), ...zahlung.shares]), gewichte), minus(bisher)));
  };
  // Wie abgegrenzteAusbuchungen: auf der Korrektur selbst nach deren Erlösen; bei EÜR trägt eine über den ganzen Rest, was offen ist
  const rechneAusbuchung = async ({ id, invoiceId, createdAt, shares }: Zahlung) => {
    const bisDahin = belegeBisher(createdAt);
    const korrektur = kette.korrekturen.findIndex((k) => k.id === invoiceId) + 1;
    const erledigt = abgegrenzt ? undefined : [ausbuchungenAuf(), await gebuchteUmbuchungen(q, [kette.original.id], id)];
    const offen = erledigt && kost1Summe(...bisDahin, ...erledigt.map(minus));
    if (korrektur > 0) return abgegrenzteAusbuchung([belegteErloese[korrektur]!], new Map(), shares, offen);
    return abgegrenzteAusbuchung(bisDahin, ausbuchungenAuf(rechnung.id), shares, offen);
  };
  const bucheAus = async (zeile: Zahlung) => {
    const gebucht = abgegrenzt ? undefined : await ausbuchungen(q, sql`id = ${zeile.id}`);
    // Zu 19 % und 7 % steht die Aufteilung im Journal, gerechnet wird nur, was dort keine Steuerzeile hat
    const rechnen = !gebucht || zeile.shares.some(({ rate }) => rate === 0);
    const gerechnet: Kost1JeSatz = rechnen ? await rechneAusbuchung(zeile) : new Map();
    ausgebucht.set(zeile.id, { beleg: zeile.invoiceId, teil: gebucht ? mitNullsatz(gebucht, gerechnet) : gerechnet });
  };
  const gleicheAus = (bis: number) => {
    const stand = kost1Summe(...bezahlt.values());
    const entgelt = kost1Summe(...belegeBisher(bis), minus(ausbuchungenAuf()));
    const alles = kost1Ausgleich(stand, entgelt, belegteErloese[0]!);
    for (const [rate, teile] of alles) if (teile.some(({ kost1 }) => !kost1)) ohneKost1.set(rate, teile);
    const erledigt = new Map([...stand, ...alles, ...kost1WieRest(kost1Anteile(stand), entgelt)]);
    const umverteilt = kost1Summe(erledigt, minus(stand));
    if ([...umverteilt.values()].some((teile) => teile.length > 0)) dazu(rechnung.id, umverteilt);
  };

  const verlauf = new Map<string, Verlauf>();
  const korrekturen = kette.korrekturen.map(({ id, lockedAt }) => ({
    id,
    kind: "korrektur" as const,
    createdAt: Number(lockedAt ?? Number.POSITIVE_INFINITY),
  }));
  for (const zeile of [...korrekturen, ...zeilen.filter(({ kind }) => kind !== "settlement")].toSorted(nachZeit)) {
    const vorher = new Map(bezahlt);
    if (zeile.kind !== "korrektur") {
      const aufgehoben = zeile.reversesId ? verlauf.get(zeile.reversesId) : undefined;
      if (aufgehoben) {
        nimmZurueck(bezahlt, zeile, aufgehoben);
        ausgebucht.delete(zeile.reversesId!);
      } else await (zeile.kind === "payment" ? zahle : bucheAus)(zeile);
    }
    gleicheAus(zeile.createdAt);
    verlauf.set(zeile.id, { vorher, nachher: new Map(bezahlt) });
  }
  return { bezahlt: kost1Summe(...bezahlt.values()), ohneKost1 };
}
