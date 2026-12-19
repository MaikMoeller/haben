import { type Cents, kategorienMit, taxOf } from "@haben/core";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { type DauerbelegValues, naechsterMonatserster } from "../../../lib/dauerbeleg-werte.ts";
import { formatSize } from "../../../lib/format.ts";
import { db, schema } from "../../db/index.ts";
import { angekuendigterAbschlagSql, inVorlageSql, keinBelegSql } from "../../db/vorlagegrundlage.ts";
import { loadFile } from "../../storage.ts";
import { decimalToCentsGerundet } from "./betrag-lesen.ts";
import { createDauerbeleg, type Dauerbeleg, DauerbelegError, type DauerbelegFile, type DauerbelegInput } from "./dauerbelege.ts";

/*
 * „Als Vorlage anlegen“ (#3298): Ein Beleg mit dem Hinweis „angekündigter Abschlag“ oder „Laut KI kein Beleg“ (etwa ein
 * Vertrag) füllt das Dauerbeleg-Formular vor. Lieferant, Beträge, Kategorie und Beschreibung kommen aus der Auslesung
 * (Entscheidung 10 des Plans), die Datei aus dem Speicher über `documents.sha256` — kein Upload, keine zweite Datei.
 * Sobald die Vorlage mit derselben Datei besteht, ist der Beleg abgeleitet „In Vorlage übernommen“.
 */

/** Ein Beleg, aus dem das Dauerbeleg-Formular vorbelegt wird (#3298) */
export interface VorlageAusBeleg {
  belegId: string;
  /** Die Datei des Belegs, am Formular verlinkt; geladen wird sie beim Speichern über ihren SHA-256 */
  datei: { href: string; name: string; groesse: string };
  /** Anfangswerte des Dauerbeleg-Formulars */
  initial: DauerbelegValues;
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
      extraction: schema.documents.extraction,
      angekuendigterAbschlag: angekuendigterAbschlagSql(schema.documents),
      keinBeleg: keinBelegSql(schema.documents),
      inVorlage: inVorlageSql(schema.documents),
    })
    .from(schema.documents)
    .where(eq(schema.documents.id, id));
  return row ?? null;
}

type BelegZeile = NonNullable<Awaited<ReturnType<typeof belegZeile>>>;

/** Nur ein offenes Original mit dem Hinweis „angekündigter Abschlag“ oder „Laut KI kein Beleg“, das an keiner Vorlage hängt (#3298) */
function darfVorlageWerden(row: BelegZeile): boolean {
  return row.status === "neu" && row.recurringDocumentId === null && row.abgelegtAm === null && (row.angekuendigterAbschlag || row.keinBeleg) && !row.inVorlage;
}

/** „19" → 1900; was keine Dauerbeleg-Satzart ist, wird übersprungen */
function satzAus(text: string): 1900 | 700 | 0 | null {
  const prozent = Number(text.replace("%", "").trim().replace(",", "."));
  return prozent === 19 ? 1900 : prozent === 7 ? 700 : prozent === 0 ? 0 : null;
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

/** Satz aus Netto und Steuer, wenn die Auslesung keine Beträge liefert: 1900, 700 oder 0 */
function satzAusBetrag(net: Cents, tax: Cents): 1900 | 700 | 0 {
  if (tax === 0) return 0;
  if (net <= 0) return 1900;
  const prozent = Math.round((tax / net) * 100);
  return prozent === 7 ? 700 : prozent === 0 ? 0 : 1900;
}

/** Kategorie aus der Auslesung, wenn sie sich als Dauerbeleg erfassen lässt; sonst leer, der Nutzer wählt sie */
function kategorieAus(roh: string | null | undefined): string {
  const eigene = (roh ?? "").trim();
  return (kategorienMit("dauerbeleg") as readonly string[]).includes(eigene) ? eigene : "";
}

/** Beschreibung je Satz aus den Belegzeilen der Auslesung, etwa „Abschlag Wasser, Abschlag Abwasser“ */
function beschreibungZu(positionen: { beschreibung?: string | null; steuersatz?: string | null }[], taxRate: 1900 | 700 | 0): string {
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
  const jeSatz = new Map<1900 | 700 | 0, { net: Cents; tax: Cents }>();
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
  return [{ taxRate: satzAusBetrag(doc.net, doc.tax), net: doc.net, tax: doc.tax }];
}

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
  const gelesen = auslesungRoh.safeParse(extraction ?? {});
  const roh = gelesen.success ? gelesen.data : {};
  const kategorie = kategorieAus(roh.kategorie);
  const positionen = roh.positionen ?? [];
  // Die Beträge der Auslesung stehen in der Belegwährung; ein Dauerbeleg rechnet in Euro. Bei Fremdwährung zählen
  // deshalb die bereits umgerechneten Werte des Belegs (`documents.net`/`tax`), nicht die Zeilen der Auslesung
  const auslesungBetraege = doc.currency === "EUR" ? (roh.betraege ?? []) : [];
  const amounts = betraegeJeSatz(auslesungBetraege, doc).map((a) => ({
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
    taxShown: zeilen.some((a) => a.tax !== 0),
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
  };
}

/** Vorbelegung des Dauerbeleg-Formulars aus einem Beleg (#3298); null, wenn ungültige id oder Beleg passt nicht */
export async function vorlageAusBeleg(id: string, heute: string): Promise<VorlageAusBeleg | null> {
  const row = await belegZeile(id);
  if (!row || !darfVorlageWerden(row)) return null;
  return {
    belegId: row.id,
    datei: { href: `/api/beleg/${row.id}?download`, name: row.filename, groesse: formatSize(row.size) },
    initial: vorlageWerteAusBeleg(row, row.extraction, heute),
  };
}

/** Die Datei des Belegs aus dem Speicher: kein Upload, dieselbe Datei (gleicher SHA-256) */
export async function dateiAusBeleg(id: string): Promise<DauerbelegFile> {
  const row = await belegZeile(id);
  if (!row || !darfVorlageWerden(row)) throw new DauerbelegError("Aus diesem Beleg lässt sich keine Vorlage anlegen.");
  return { bytes: await loadFile(row.sha256), filename: row.filename };
}

/** SHA-256 der Datei eines Belegs für den Sichtcheck vor dem Speichern (#3386); unbekannte Kennung ergibt null */
export async function shaAusBeleg(id: string): Promise<string | null> {
  const row = await belegZeile(id);
  return row?.sha256 ?? null;
}

/** Legt die Vorlage aus einem Beleg an (#3298): ihre Datei ist die des Belegs, der danach „In Vorlage übernommen“ ist */
export async function createDauerbelegAusBeleg(actor: string, belegId: string, input: DauerbelegInput): Promise<Dauerbeleg> {
  const file = await dateiAusBeleg(belegId);
  return createDauerbeleg(actor, input, file);
}
