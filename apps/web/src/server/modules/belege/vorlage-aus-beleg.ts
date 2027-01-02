import { type Cents, formatTaxRate, kategorienMit, taxOf } from "@haben/core";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { alsDauerbelegAnlegenMoeglich, alsVorlageAnlegenMoeglich } from "../../../lib/belegliste.ts";
import { type DauerbelegAnfang, type DauerbelegValues, naechsterMonatserster } from "../../../lib/dauerbeleg-werte.ts";
import { LEERE_LAUFZEIT } from "../../../lib/vertragslaufzeit.ts";
import { formatSize } from "../../../lib/format.ts";
import { db, schema } from "../../db/index.ts";
import { angekuendigterAbschlagSql, keinBelegSql, keineRechnungSql } from "../../db/vorlagegrundlage.ts";
import { loadFile } from "../../storage.ts";
import { decimalToCentsGerundet } from "./betrag-lesen.ts";
import { createDauerbeleg, type Dauerbeleg, DauerbelegError, type DauerbelegFile, type DauerbelegInput } from "./dauerbelege.ts";
import { satzAusText } from "./steuersatz-lesen.ts";
import { rechnungsWerte } from "./vorlage-aus-rechnung.ts";
import { vorlagenZumSha } from "./vorlagegrundlage.ts";

/*
 * „Als Vorlage anlegen“ (#3298): Ein Beleg mit dem Hinweis „angekündigter Abschlag“ oder „Laut KI kein Beleg“ (etwa ein
 * Vertrag) füllt das Dauerbeleg-Formular vor. Lieferant, Beträge, Kategorie und Beschreibung kommen aus der Auslesung
 * (Entscheidung 10 des Plans), die Datei aus dem Speicher über `documents.sha256` — kein Upload, keine zweite Datei.
 * Sobald die Vorlage mit derselben Datei besteht, ist der Beleg abgeleitet „In Vorlage übernommen“.
 *
 * „Als Dauerbeleg anlegen“ (#4479) geht denselben Weg mit einer gewöhnlichen Rechnung. Sie bleibt eine Rechnung, und ihre
 * Werte kommen aus den gespeicherten Angaben (vorlage-aus-rechnung.ts).
 */

/** Ein Beleg, aus dem das Dauerbeleg-Formular vorbelegt wird (#3298) */
export interface VorlageAusBeleg {
  belegId: string;
  /** vorlagegrundlage: danach „In Vorlage übernommen“; rechnung: bleibt eine gewöhnliche Rechnung (#4479) */
  art: "vorlagegrundlage" | "rechnung";
  /** Die Datei des Belegs, am Formular verlinkt; geladen wird sie beim Speichern über ihren SHA-256 */
  datei: { href: string; name: string; groesse: string };
  /**
   * Was an den Beträgen zu prüfen ist, sonst null. Vorlagegrundlage: warum sie leer bleiben, obwohl der Beleg welche hat (#2805);
   * der Satz ist dann erst zu wählen. Rechnung: ob ihre Umsatzsteuer übernommen ist (#4479)
   */
  hinweis: string | null;
  /** Anfangswerte des Dauerbeleg-Formulars */
  initial: DauerbelegAnfang;
}

/** Uhrform der Kennung: `?beleg=<id>` kommt aus der Adresse, eine ungültige id ergibt kein Fehler, nur kein Formular */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const zahlOderText = z.union([z.string(), z.number()]).transform(String);

/** Was das Formular aus `documents.extraction` braucht; unbekannte Felder und ältere Antworten stören nicht */
const auslesungRoh = z.object({
  kategorie: z.string().nullish(),
  betraege: z.array(z.object({ steuersatz: zahlOderText, netto: zahlOderText, steuer: zahlOderText.nullish(), vorzeichen: z.string().nullish() })).nullish(),
  positionen: z.array(z.object({ beschreibung: z.string().nullish(), steuersatz: zahlOderText.nullish() })).nullish(),
});

async function belegZeile(id: string) {
  if (!UUID.test(id)) return null;
  const [row] = await db
    .select({
      id: schema.documents.id,
      sha256: schema.documents.sha256,
      filename: schema.documents.filename,
      size: schema.documents.size,
      status: schema.documents.status,
      recurringDocumentId: schema.documents.recurringDocumentId,
      abgelegtAm: schema.documents.abgelegtAm,
      supplierName: schema.documents.supplierName,
      supplierUstId: schema.documents.supplierUstId,
      supplierContactId: schema.documents.supplierContactId,
      payment: schema.documents.payment,
      currency: schema.documents.currency,
      net: schema.documents.net,
      tax: schema.documents.tax,
      category: schema.documents.category,
      ownAccountId: schema.documents.ownAccountId,
      privateShare: schema.documents.privateShare,
      serviceFrom: schema.documents.serviceFrom,
      serviceTo: schema.documents.serviceTo,
      reverseCharge: schema.documents.reverseCharge,
      abrechnung: schema.documents.abrechnung,
      extraction: schema.documents.extraction,
      angekuendigterAbschlag: angekuendigterAbschlagSql(schema.documents),
      keinBeleg: keinBelegSql(schema.documents),
      keineRechnung: keineRechnungSql(schema.documents),
      // `documents.id` ausgeschrieben: Drizzle ließe die Tabelle weg, und `id` wäre die der Unterabfrage
      storniert: sql<boolean>`exists (select 1 from document_cancellations s where s.document_id = documents.id)`,
      selbstAusgestellt: sql<boolean>`exists (select 1 from self_billings g where g.document_id = documents.id)`,
    })
    .from(schema.documents)
    .where(eq(schema.documents.id, id));
  return row ?? null;
}

type BelegZeile = NonNullable<Awaited<ReturnType<typeof belegZeile>>>;

/** Nach denselben Regeln wie die beiden Einträge im Menü `⋯` des Belegs; null, wenn keiner davon dort stünde */
async function vorlageArt(row: BelegZeile): Promise<VorlageAusBeleg["art"] | null> {
  const vorlagen = await vorlagenZumSha(row.sha256);
  if (alsVorlageAnlegenMoeglich(row, row, vorlagen)) return "vorlagegrundlage";
  return alsDauerbelegAnlegenMoeglich(row, row, vorlagen) ? "rechnung" : null;
}

/** Die Sätze eines Dauerbelegs; andere gibt es dort nicht (#2171) */
const DAUERBELEG_SAETZE = [1900, 700, 0] as const;
type DauerbelegSatz = (typeof DAUERBELEG_SAETZE)[number];

/** „19" → 1900; null, wenn der Satz fehlt, nicht lesbar ist oder ein Dauerbeleg ihn nicht kennt (#2805) */
function satzAus(text: string): DauerbelegSatz | null {
  const satz = satzAusText(text);
  return DAUERBELEG_SAETZE.find((s) => s === satz) ?? null;
}

function centsAus(wert: string | null | undefined): Cents | null {
  const text = (wert ?? "").trim();
  return text === "" ? null : (decimalToCentsGerundet(text)?.cents ?? null);
}

/** Betrag mit dem Vorzeichen der Auslesung (#2485): `minus` dreht den Betrag, sonst gilt das gedruckte Minus */
function betragAus(wert: string | null | undefined, vorzeichen?: string | null): Cents | null {
  const betrag = centsAus(wert);
  if (betrag === null) return null;
  const abs = Math.abs(betrag);
  if (abs === 0) return 0;
  const negativ = vorzeichen === "minus" || (vorzeichen !== "plus" && betrag < 0);
  return negativ ? -abs : abs;
}

/**
 * Satz aus Netto und Steuer, wenn die Auslesung keine Beträge liefert; null, wenn keiner passt, etwa bei 20 % (#2805). Bei
 * kleinen Beträgen rundet das Verhältnis daneben, dort zählt die gerechnete Steuer: 0,06 € auf 0,30 € sind 19 %.
 */
function satzAusBetrag(net: Cents, tax: Cents): DauerbelegSatz | null {
  if (tax === 0) return 0;
  if (net <= 0) return null;
  const prozent = Math.round((tax / net) * 100);
  return DAUERBELEG_SAETZE.find((satz) => satz === prozent * 100 || taxOf(net, satz) === tax) ?? null;
}

/** Kategorie aus der Auslesung, wenn sie sich als Dauerbeleg erfassen lässt; sonst leer, der Nutzer wählt sie */
function kategorieAus(roh: string | null | undefined): string {
  const eigene = (roh ?? "").trim();
  return (kategorienMit("dauerbeleg") as readonly string[]).includes(eigene) ? eigene : "";
}

/** Beschreibung je Satz aus den Belegzeilen der Auslesung, etwa „Abschlag Wasser, Abschlag Abwasser“ */
function beschreibungZu(positionen: { beschreibung?: string | null; steuersatz?: string | null }[], taxRate: DauerbelegSatz): string {
  const texte = [
    ...new Set(
      positionen
        .filter((p) => p.steuersatz != null && satzAus(p.steuersatz) === taxRate)
        .map((p) => (p.beschreibung ?? "").trim())
        .filter((text) => text !== ""),
    ),
  ];
  return texte.join(", ").slice(0, 200);
}

/**
 * Beträge der Auslesung je Steuersatz, summed je Satz (das Formular trägt jeden Satz je Kategorie einmal). Dauerbelege
 * tragen nur nicht-negative Ausgaben: Zeilen mit Vorzeichen `minus` (Gutschrift, Abzug) mindern ihren Satz, und was
 * danach negativ bleibt, wird nicht ins Formular übernommen.
 */
function betraegeJeSatz(zeilen: { steuersatz: string; netto: string; steuer?: string | null; vorzeichen?: string | null }[], doc: { net: Cents; tax: Cents }) {
  const jeSatz = new Map<DauerbelegSatz, { net: Cents; tax: Cents }>();
  for (const zeile of zeilen) {
    const taxRate = satzAus(zeile.steuersatz);
    const net = betragAus(zeile.netto, zeile.vorzeichen);
    if (taxRate === null || net === null) continue;
    const tax = betragAus(zeile.steuer, zeile.vorzeichen) ?? taxOf(net, taxRate);
    const bisher = jeSatz.get(taxRate) ?? { net: 0, tax: 0 };
    jeSatz.set(taxRate, { net: bisher.net + net, tax: bisher.tax + tax });
  }
  const gelesen = [...jeSatz.entries()].map(([taxRate, b]) => ({ taxRate, ...b })).filter((a) => a.net >= 0 && a.tax >= 0 && (a.net > 0 || a.tax > 0));
  if (gelesen.length > 0) return gelesen;
  // Keine lesbaren Beträge in der Auslesung: die Beträge des Belegs selbst (bei Fremdwährung bereits in Euro), ein Satz
  // aus dem Verhältnis von Steuer zu Netto. Ein negativer Beleg (Gutschrift) ergibt keine Ausgabenvorlage
  if (doc.net < 0 || doc.tax < 0) return [];
  if (doc.net === 0 && doc.tax === 0) return [];
  const taxRate = satzAusBetrag(doc.net, doc.tax);
  return taxRate === null ? [] : [{ taxRate, net: doc.net, tax: doc.tax }];
}

type Belegbetraege = { currency: string; net: Cents; tax: Cents };

const auslesungAus = (extraction: Record<string, unknown> | null) => {
  const gelesen = auslesungRoh.safeParse(extraction ?? {});
  return gelesen.success ? gelesen.data : {};
};

/**
 * Hinweis am Dauerbeleg-Formular, wenn die Beträge am Steuersatz scheitern (#2805): Er ist nicht lesbar, ein Dauerbeleg kennt
 * ihn nicht, oder Netto und Steuer des Belegs passen zu keinem. Dann bleiben alle Beträge leer; nur der Rest zu 19, 7 oder 0 %
 * sähe vollständig aus. null, wenn sie übernommen sind oder der Beleg keine hat.
 */
export function vorlageHinweis(doc: Belegbetraege, extraction: Record<string, unknown> | null): string | null {
  const texte = (auslesungAus(extraction).betraege ?? []).map((b) => b.steuersatz);
  const fremd = [...new Set(texte.filter((text) => satzAus(text) === null).map(satzAusText))];
  const grund = fremd.includes(null)
    ? "Ein Steuersatz des Belegs ist nicht lesbar oder liegt über 25 %"
    : fremd.length > 0
      ? `Dauerbelege kennen nur 19, 7 und 0 %, der Beleg weist ${fremd.map((satz) => formatTaxRate(satz!)).join(" und ")} aus`
      : vorlageBetraege(doc, extraction).length === 0 && doc.net >= 0 && doc.tax > 0
        ? "Netto und Steuer des Belegs passen weder zu 19 noch zu 7 %"
        : null;
  return (
    grund &&
    `${grund}. Deshalb sind die Beträge leer, trag Satz und Beträge selbst ein. Bei ausländischer Umsatzsteuer: „Nicht ausgewiesen“ und der Bruttobetrag.`
  );
}

/** Die Beträge je Steuersatz, die ein Dauerbeleg übernimmt; leer, wenn der Beleg keine hat oder ein Satz nicht passt (`vorlageHinweis`) */
function vorlageBetraege(doc: Belegbetraege, extraction: Record<string, unknown> | null) {
  const betraege = auslesungAus(extraction).betraege ?? [];
  if (betraege.some((b) => satzAus(b.steuersatz) === null)) return [];
  // Die Beträge der Auslesung stehen in der Belegwährung; ein Dauerbeleg rechnet in Euro. Bei Fremdwährung zählen
  // deshalb die bereits umgerechneten Werte des Belegs (`documents.net`/`tax`), nicht die Zeilen der Auslesung
  return betraegeJeSatz(doc.currency === "EUR" ? betraege : [], doc);
}

/**
 * Weist der Beleg Umsatzsteuer aus? Auch die Steuer einer Zeile ohne lesbaren Satz zählt, der Beleg selbst trägt sie nicht.
 * Ist sie unleserlich, gilt sie als ausgewiesen, wie beim Vorschlag § 13b (`steuerbehandlungVorschlag`), außer zu 0 %.
 */
const steuerAusgewiesen = (doc: Belegbetraege, extraction: Record<string, unknown> | null) =>
  doc.tax !== 0 || (auslesungAus(extraction).betraege ?? []).some((b) => (centsAus(b.steuer) ?? (satzAus(b.steuersatz) === 0 ? 0 : null)) !== 0);

/**
 * Anfangswerte des Dauerbeleg-Formulars aus einem Beleg (#3298): Lieferant, Bezahlung und Beträge aus der Auslesung, je
 * Steuersatz eine Position mit Kategorie und Beschreibung. Gelesen wird `extraction`, nicht die Splits des Belegs: Die
 * Positionen einer Vorlagegrundlage sind ausgeblendet, die Auslesung ist ihre Vorlage.
 */
export function vorlageWerteAusBeleg(
  doc: {
    supplierName: string;
    supplierUstId: string;
    supplierContactId: string | null;
    payment: DauerbelegValues["payment"];
    currency: string;
    net: Cents;
    tax: Cents;
  },
  extraction: Record<string, unknown> | null,
  heute: string,
): DauerbelegValues {
  const roh = auslesungAus(extraction);
  const kategorie = kategorieAus(roh.kategorie);
  const positionen = roh.positionen ?? [];
  const amounts = vorlageBetraege(doc, extraction).map((a) => ({
    ...a,
    category: kategorie,
    description: beschreibungZu(positionen, a.taxRate),
  }));
  const zeilen = amounts.length > 0 ? amounts : [{ taxRate: 0 as const, net: 0, tax: 0, category: kategorie, description: "" }];
  const lieferant = doc.supplierName.trim();
  const nextDate = naechsterMonatserster(heute);
  return {
    name: (lieferant ? `Abschlag ${lieferant}` : "Abschlag").slice(0, 200),
    supplierName: doc.supplierName,
    supplierUstId: doc.supplierUstId,
    supplierContactId: doc.supplierContactId,
    reference: "",
    payment: doc.payment,
    amounts: zeilen,
    // Bleiben die Beträge am Satz hängen, stünde sonst „Nicht ausgewiesen“ da, obwohl der Beleg Steuer ausweist (#2805)
    taxShown: zeilen.some((a) => a.tax !== 0) || (vorlageHinweis(doc, extraction) !== null && steuerAusgewiesen(doc, extraction)),
    kleinbetrag: false,
    note: "",
    recurrence: "P1M",
    nextDate,
    // Ankertag wie am leeren Formular: der Tag des ersten Termins, änderbar (#3390)
    anchorDay: Number(nextDate.slice(8, 10)),
    // Vertragsbeginn wie am leeren Formular (#3274): der erste Termin, änderbar
    startDate: nextDate,
    endDate: null,
    dueDays: 0,
    laufzeit: LEERE_LAUFZEIT,
  };
}

/** Vorbelegung des Dauerbeleg-Formulars aus einem Beleg (#3298); null, wenn ungültige id oder Beleg passt nicht */
export async function vorlageAusBeleg(id: string, heute: string): Promise<VorlageAusBeleg | null> {
  const row = await belegZeile(id);
  const art = row && (await vorlageArt(row));
  if (!art) return null;
  const werte =
    art === "rechnung"
      ? await rechnungsWerte(row, heute)
      : { hinweis: vorlageHinweis(row, row.extraction), initial: vorlageWerteAusBeleg(row, row.extraction, heute) };
  return { belegId: row.id, art, datei: { href: `/api/beleg/${row.id}?download`, name: row.filename, groesse: formatSize(row.size) }, ...werte };
}

/** Die Datei des Belegs aus dem Speicher: kein Upload, dieselbe Datei (gleicher SHA-256) */
export async function dateiAusBeleg(id: string): Promise<DauerbelegFile> {
  const row = await belegZeile(id);
  if (!row || !(await vorlageArt(row))) throw new DauerbelegError("Aus diesem Beleg lässt sich keine Vorlage anlegen.");
  return { bytes: await loadFile(row.sha256), filename: row.filename };
}

/** SHA-256 der Datei eines Belegs für den Sichtcheck vor dem Speichern (#3386); unbekannte Kennung ergibt null */
export async function shaAusBeleg(id: string): Promise<string | null> {
  const row = await belegZeile(id);
  return row?.sha256 ?? null;
}

/** Legt die Vorlage aus einem Beleg an (#3298, #4479): ihre Datei ist die des Belegs */
export async function createDauerbelegAusBeleg(actor: string, belegId: string, input: DauerbelegInput): Promise<Dauerbeleg> {
  const file = await dateiAusBeleg(belegId);
  return createDauerbeleg(actor, input, file);
}
