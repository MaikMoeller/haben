import {
  EINGESCHLAFEN_NACH_MONATEN,
  kundenStatus,
  kundenStichtag,
  roundHalfAwayFromZero,
  vorjahreszeitraum,
  zahlungsdauerKunde,
  zahlungsdauerRechnung,
  type BasisPoints,
  type InvoiceDocumentType,
  type KundenDauer,
  type KundenStand,
  type RechnungsDauer,
  type Zeitraum,
} from "@haben/core";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { OHNE_KONTAKT, type KundenZahl } from "../../../lib/kunden-auswahl.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { invoiceLosses, invoicePaymentDates, listInvoices, ratenplaeneFor } from "../rechnungen/index.ts";

/*
 * Auswertungen › Kunden (#1384, #3181): Rangliste nach Umsatz mit Status, Abhängigkeit von den größten Kunden und
 * Zahlungsdauer je Kunde, dazu die Rechnungen hinter jeder Zahl. Beide rechnen aus derselben Grundlage.
 * Rechnet nur aus festgeschriebenen Rechnungen, Zahlungen und Mahnungen und bucht nichts.
 */

export interface KundenZeile extends KundenStand {
  contactId: string;
  name: string;
  /** Netto aller festgeschriebenen Rechnungen im Zeitraum, Stornos und Korrekturen verrechnet */
  netto: number;
  anteilBp: BasisPoints;
  /** Netto im selben Zeitraum ein Jahr früher */
  vorjahrNetto: number;
  /** Rechnungen, Stornos und Korrekturen im Vorjahreszeitraum: Heben sie sich auf, führt auch 0,00 € zu ihnen */
  vorjahrBelege: number;
  anzahlRechnungen: number;
  /** Aus den bezahlten Rechnungen des Zeitraums; null, wenn keine bezahlt ist */
  dauer: KundenDauer | null;
  mahnungen: number;
  /** Als Forderungsausfall ausgebuchte Rechnungen: gesondert, nicht in der Zahlungsdauer */
  ausgebucht: { anzahl: number; betrag: number };
}

export interface KundenBericht {
  zeitraum: Zeitraum;
  vorjahr: Zeitraum;
  /** Mit dieser Schwelle ist der Status gerechnet */
  schwelle: number;
  /** Summe der Rangliste und der Rechnungen ohne Kontakt */
  netto: number;
  ohneKontakt: { netto: number; anzahlRechnungen: number };
  zeilen: KundenZeile[];
  /** Anteil der größten 1, 3 und 5 Kunden am Gesamtumsatz */
  abhaengigkeit: { top1Bp: BasisPoints; top3Bp: BasisPoints; top5Bp: BasisPoints };
}

const anteil = (teil: number, summe: number): BasisPoints => (summe > 0 ? roundHalfAwayFromZero((teil * 10_000) / summe) : 0);

/**
 * Zahlungsdauer je bezahlter Rechnung (`zahlungsdauerRechnung`) aus den Zahlungseingängen mit Tag und Betrag. Rechnungen
 * ohne Eingang, etwa durch Verrechnung oder Ausbuchung ganz erledigt, haben keine Dauer und fehlen. Auch Rechnungen mit
 * Ratenzahlung (#4065) fehlen: Gemessen an der Rechnung wäre jede Rate zu spät, vereinbart war sie so.
 */
export async function zahlungsdauern(rechnungen: { id: string }[], q: Db | Tx = db): Promise<Map<string, RechnungsDauer>> {
  const zahlungen = await invoicePaymentDates(
    rechnungen.map((i) => i.id),
    q,
  );
  const raten = await ratenplaeneFor(
    rechnungen.map((i) => i.id),
    q,
  );
  const dauern = new Map<string, RechnungsDauer>();
  for (const i of rechnungen.filter(({ id }) => !raten.has(id))) {
    // Bei einer ersetzten Rechnung rechnen Datum und Frist der ursprünglichen, die der Kunde bezahlt hat
    const stand = zahlungen.get(i.id);
    const dauer = stand && zahlungsdauerRechnung({ issueDate: stand.issueDate, dueDate: stand.dueDate, zahlungen: stand.zahlungen });
    if (dauer) dauern.set(i.id, dauer);
  }
  return dauern;
}

type Rechnung = Awaited<ReturnType<typeof listInvoices>>[number];

interface Grundlage {
  /** Alle Jahre, für den Status */
  festgeschrieben: Rechnung[];
  aktuell: Rechnung[];
  vorher: Rechnung[];
  /** Je Rechnung des Zeitraums */
  dauern: Map<string, RechnungsDauer>;
  verluste: Map<string, number>;
  mahnungen: Map<string, number>;
}

/** Was Rangliste und Rechnungen hinter einer Zahl gemeinsam haben: Die Liste ergibt dadurch genau die Zahl */
async function grundlage(zeitraum: Zeitraum, heute: string, q: Db | Tx): Promise<Grundlage> {
  const vorjahr = vorjahreszeitraum(zeitraum);
  const festgeschrieben = (await listInvoices(heute, undefined, q)).filter((i) => i.status === "final" && !i.withdrawn);
  const imZeitraum = (z: Zeitraum) => festgeschrieben.filter((i) => i.issueDate >= z.von && i.issueDate <= z.bis);
  const aktuell = imZeitraum(zeitraum);
  const rechnungsIds = aktuell.filter((i) => i.kind === "rechnung").map((i) => i.id);
  const mahnzeilen =
    rechnungsIds.length > 0
      ? await q.select({ invoiceId: schema.dunnings.invoiceId }).from(schema.dunnings).where(inArray(schema.dunnings.invoiceId, rechnungsIds))
      : [];
  const mahnungen = new Map<string, number>();
  for (const { invoiceId } of mahnzeilen) mahnungen.set(invoiceId, (mahnungen.get(invoiceId) ?? 0) + 1);
  return {
    festgeschrieben,
    aktuell,
    vorher: imZeitraum(vorjahr),
    dauern: await zahlungsdauern(
      aktuell.filter((i) => i.kind === "rechnung" && i.listStatus === "bezahlt"),
      q,
    ),
    verluste: await invoiceLosses(rechnungsIds, q),
    mahnungen,
  };
}

const summe = (liste: readonly Rechnung[]) => liste.reduce((s, i) => s + i.net, 0);

/** Rechnungen je Kontakt; ohne Kontakt unter `OHNE_KONTAKT` */
function jeKontakt(liste: readonly Rechnung[]): Map<string, Rechnung[]> {
  const gruppen = new Map<string, Rechnung[]>();
  for (const i of liste) {
    const key = i.contactId ?? OHNE_KONTAKT;
    const gruppe = gruppen.get(key);
    if (gruppe) gruppe.push(i);
    else gruppen.set(key, [i]);
  }
  return gruppen;
}

/** Die Zahlen eines Kunden aus seinen Rechnungen im Zeitraum (`eigene`), ohne Status und Vorjahr */
function kundenZahlen(eigene: readonly Rechnung[], gesamt: number, { dauern, verluste, mahnungen }: Grundlage) {
  const ausgebucht = eigene.map((i) => verluste.get(i.id) ?? 0).filter((betrag) => betrag > 0);
  const netto = summe(eigene);
  return {
    netto,
    anteilBp: anteil(netto, gesamt),
    anzahlRechnungen: eigene.filter((i) => i.kind === "rechnung").length,
    dauer: zahlungsdauerKunde(eigene.flatMap((i) => dauern.get(i.id) ?? [])),
    mahnungen: eigene.reduce((s, i) => s + (mahnungen.get(i.id) ?? 0), 0),
    ausgebucht: { anzahl: ausgebucht.length, betrag: ausgebucht.reduce((s, betrag) => s + betrag, 0) },
  };
}

/** Je Ersatzrechnung die Rechnung, an deren Stelle sie steht; eine Rechnung hat höchstens einen festgeschriebenen Ersatz */
async function ersetzteRechnungen(q: Db | Tx): Promise<Map<string, string>> {
  const { id, replacesInvoiceId, status } = schema.invoices;
  const zeilen = await q
    .select({ id, ersetzt: replacesInvoiceId })
    .from(schema.invoices)
    .where(and(eq(status, "final"), isNotNull(replacesInvoiceId)));
  return new Map(zeilen.map((z) => [z.id, z.ersetzt!]));
}

/**
 * Die Tage für den Status, wie sie am Stichtag galten. Stornos und Korrekturen sind kein Zeichen, dass der Kunde noch kauft.
 * Eine Ersatzrechnung ist nur ein neuer Beleg für dieselbe Leistung: Es zählt der Tag der ursprünglichen, wie bei der
 * Zahlungsdauer. Eine stornierte Rechnung fehlt erst ab dem Tag ihres Stornos; so
 * bleibt ein vergangener Zeitraum, wie er war, außer eine Ersatzrechnung kommt später dazu.
 */
function rechnungstage(festgeschrieben: readonly Rechnung[], ersetzt: ReadonlyMap<string, string>, stichtag: string) {
  const tage = new Map(festgeschrieben.map((i) => [i.id, i.issueDate]));
  const storniert = new Set(festgeschrieben.flatMap((i) => (i.kind === "storno" && i.correctsId && i.issueDate <= stichtag ? [i.correctsId] : [])));
  const ursprung = (id: string): string => {
    const vorher = ersetzt.get(id);
    return vorher ? ursprung(vorher) : id;
  };
  return (rechnungen: readonly Rechnung[]) =>
    rechnungen.filter((i) => i.kind === "rechnung" && !storniert.has(i.id)).map((i) => tage.get(ursprung(i.id)) ?? i.issueDate);
}

/**
 * Rangliste des Zeitraums. Eine Zeile bekommt, wer im Zeitraum eine Rechnung, ein Storno oder eine Korrektur hat, dazu jeder
 * eingeschlafene Kunde, auch ohne Umsatz. `schwelle`: nach so vielen Monaten ohne Rechnung gilt ein Kunde als eingeschlafen.
 */
export async function kundenBericht(zeitraum: Zeitraum, heute: string, schwelle = EINGESCHLAFEN_NACH_MONATEN, q: Db | Tx = db): Promise<KundenBericht> {
  const basis = await grundlage(zeitraum, heute, q);
  const aktuell = jeKontakt(basis.aktuell);
  const vorher = jeKontakt(basis.vorher);
  const gesamt = summe(basis.aktuell);
  const tage = rechnungstage(basis.festgeschrieben, await ersetzteRechnungen(q), kundenStichtag(zeitraum, heute));
  const zeilen = [...jeKontakt(basis.festgeschrieben)]
    .filter(([contactId]) => contactId !== OHNE_KONTAKT)
    .flatMap(([contactId, alle]): KundenZeile[] => {
      const eigene = aktuell.get(contactId) ?? [];
      const vorjahrEigene = vorher.get(contactId) ?? [];
      const stand = kundenStatus(tage(alle), zeitraum, heute, schwelle);
      if (eigene.length === 0 && stand.status !== "eingeschlafen") return [];
      const name = (eigene[0] ?? alle[0]!).customer;
      const zahlen = kundenZahlen(eigene, gesamt, basis);
      return [{ contactId, name, ...stand, ...zahlen, vorjahrNetto: summe(vorjahrEigene), vorjahrBelege: vorjahrEigene.length }];
    })
    .sort((a, b) => b.netto - a.netto || a.name.localeCompare(b.name, "de"));

  const topAnteil = (n: number) =>
    anteil(
      zeilen.slice(0, n).reduce((s, z) => s + Math.max(z.netto, 0), 0),
      gesamt,
    );
  const ohneKontakt = aktuell.get(OHNE_KONTAKT) ?? [];
  return {
    zeitraum,
    vorjahr: vorjahreszeitraum(zeitraum),
    schwelle,
    netto: gesamt,
    ohneKontakt: { netto: summe(ohneKontakt), anzahlRechnungen: ohneKontakt.filter((i) => i.kind === "rechnung").length },
    zeilen,
    abhaengigkeit: { top1Bp: topAnteil(1), top3Bp: topAnteil(3), top5Bp: topAnteil(5) },
  };
}

/** Eine Rechnung hinter einer Zahl der Rangliste */
export interface KundenRechnung {
  id: string;
  number: string | null;
  issueDate: string;
  kind: "rechnung" | "storno" | "korrektur";
  variant: "abschlag" | "schluss" | null;
  documentType: InvoiceDocumentType | null;
  netto: number;
  dauer: RechnungsDauer | null;
  mahnungen: number;
  ausgebucht: number;
}

/** Die Rechnungen hinter einer Zahl der Rangliste, die neueste zuerst; `kunde` ist die Kontakt-ID oder `OHNE_KONTAKT` */
export async function kundenRechnungen(zeitraum: Zeitraum, heute: string, kunde: string, zahl: KundenZahl, q: Db | Tx = db): Promise<KundenRechnung[]> {
  const basis = await grundlage(zeitraum, heute, q);
  const gehoertDazu: Record<KundenZahl, (i: Rechnung) => boolean> = {
    umsatz: () => true,
    vorjahr: () => true,
    rechnungen: (i) => i.kind === "rechnung",
    zahlung: (i) => basis.dauern.has(i.id),
    mahnungen: (i) => basis.mahnungen.has(i.id),
    ausgebucht: (i) => (basis.verluste.get(i.id) ?? 0) > 0,
  };
  return (jeKontakt(zahl === "vorjahr" ? basis.vorher : basis.aktuell).get(kunde) ?? []).filter(gehoertDazu[zahl]).map((i) => ({
    id: i.id,
    number: i.number,
    issueDate: i.issueDate,
    kind: i.kind,
    variant: i.variant,
    documentType: i.documentType,
    netto: i.net,
    dauer: basis.dauern.get(i.id) ?? null,
    mahnungen: basis.mahnungen.get(i.id) ?? 0,
    ausgebucht: basis.verluste.get(i.id) ?? 0,
  }));
}
