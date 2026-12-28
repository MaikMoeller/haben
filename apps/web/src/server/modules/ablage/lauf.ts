import { companyFilename, type Seller } from "@haben/dokumente";
import { and, asc, eq, gte, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { invoiceTitle } from "../../../lib/invoice.ts";
import { db, schema } from "../../db/index.ts";
import { eingaengeUebertragen, fehlgeschlageneEingaenge, offeneEingaenge } from "./eingang.ts";
import { archiveTargetSummary, loadArchiveTarget, zielGilt, type ArchiveTarget } from "./einstellungen.ts";
import { MAX_VERSUCHE, schonAlsEingang, speichern, weitergeben, type AblageErgebnis, type Auswahl } from "./protokoll.ts";
import { generatedPdf } from "../../erzeugtes-pdf.ts";

/*
 * Ablage festgeschriebener Rechnungen: Haben schickt jede ab `since` festgeschriebene Rechnung, Stornorechnung und
 * Korrektur einmal an die eingestellte Adresse. Was zu schicken ist, ergibt sich aus den Daten (festgeschrieben, noch
 * nicht übertragen), nicht aus einem Aufruf beim Festschreiben: So kommt jeder Weg dorthin an, auch Storno und
 * wiederkehrende Rechnungen, und ein Fehlschlag wird beim nächsten Lauf wiederholt. Eingangsdokumente gehen im selben
 * Lauf mit (eingang.ts).
 */

export { MAX_VERSUCHE, type AblageErgebnis };

export const ABLAGE_ACTOR = "system:ablage";

/** Je Lauf höchstens so viele Rechnungen und so viele Eingangsdokumente; der Rest folgt beim nächsten */
const MAX_JE_LAUF = 50;

type Kandidat = Pick<typeof schema.invoices.$inferSelect, "id" | "kind" | "variant" | "documentType" | "issueDate"> & {
  number: string;
  buyer: { name: string } | null;
  format: string;
  pdf: Buffer | null;
  pdfSha256: string | null;
  xml: string | null;
  xmlSha256: string | null;
  /** Verkäufer, wie er auf der Rechnung steht */
  seller: Pick<Seller, "name"> | null;
  /** Datei des letzten Fehlversuchs an diese Adresse */
  previous: { filename: string; sha256: string } | null;
};

/** Fehlertext an der Rechnung, wenn ihr PDF nicht lesbar ist; die Meldung des Speichers nennt Pfade des Servers */
const PDF_UNLESBAR = "PDF fehlt im Dokumentenspeicher oder ist beschädigt";

/**
 * Bleibt „Rechnung-“ in jeder Sprache: Regeln im Archiv können am Namen hängen (#2400). Dieselbe Datei behält nach einem
 * Fehlversuch ihren Namen: Ging nur die Antwort verloren, hat das Archiv sie schon und erkennt sie am Namen wieder (#2535).
 */
function dateiname(invoice: Kandidat, sha256: string | null, extension: "pdf" | "xml"): string {
  if (invoice.previous?.sha256 === sha256) return invoice.previous.filename;
  const syntax = invoice.format === "xrechnung-ubl" ? "ubl" : "cii";
  return companyFilename(`Rechnung-${invoice.number}${extension === "xml" ? `-${syntax}` : ""}`, invoice.seller?.name, extension);
}

/** Datei, die an das Archiv geht: die E-Rechnung wie festgeschrieben oder auf Wunsch immer das PDF */
export async function fileFor(invoice: Kandidat, choice: ArchiveTarget["file"]) {
  const xmlOriginal = invoice.format !== "zugferd" && choice === "original";
  if (xmlOriginal && invoice.xml && invoice.xmlSha256) {
    const filename = dateiname(invoice, invoice.xmlSha256, "xml");
    return { bytes: new TextEncoder().encode(invoice.xml), filename, mimeType: "application/xml", sha256: invoice.xmlSha256 };
  }
  const pdf = await generatedPdf(invoice.pdf, invoice.pdfSha256);
  if (pdf && invoice.pdfSha256)
    return { bytes: new Uint8Array(pdf), filename: dateiname(invoice, invoice.pdfSha256, "pdf"), mimeType: "application/pdf", sha256: invoice.pdfSha256 };
  return null;
}

/** Festgeschriebene Rechnungen seit `since`, die an diese Adresse noch nicht übertragen sind */
async function kandidaten(target: ArchiveTarget, auswahl: Auswahl): Promise<Kandidat[]> {
  const i = schema.invoices;
  const d = schema.archiveDeliveries;
  const rows = await db
    .select({
      id: i.id,
      number: i.number,
      kind: i.kind,
      variant: i.variant,
      documentType: i.documentType,
      issueDate: i.issueDate,
      buyer: i.buyer,
      format: i.format,
      pdf: i.pdf,
      pdfSha256: i.pdfSha256,
      xml: i.xml,
      xmlSha256: i.xmlSha256,
      seller: i.seller,
      previous: { filename: d.filename, sha256: d.sha256 },
    })
    .from(i)
    .leftJoin(d, and(eq(d.invoiceId, i.id), eq(d.url, target.url)))
    .where(
      and(
        eq(i.status, "final"),
        isNotNull(i.number),
        gte(i.lockedAt, target.since),
        // Aus einem Umzug übernommene Rechnungen (lexofficeVoucherId gilt für jede Quelle) liegen schon im alten Programm
        isNull(i.lexofficeVoucherId),
        auswahl === "neu" ? isNull(d.id) : or(isNull(d.id), and(eq(d.status, "fehler"), auswahl === "alle" ? sql`true` : lt(d.attempts, MAX_VERSUCHE))),
      ),
    )
    .orderBy(asc(i.lockedAt))
    .limit(MAX_JE_LAUF);
  return rows.flatMap(({ number, buyer, ...row }) => (number ? [{ ...row, number, buyer: buyer && { name: buyer.name } }] : []));
}

/** Ein Lauf auf einmal, ob stündlich, nach dem Festschreiben oder von Hand; ein zweiter wartet auf ihn */
let laufend: Promise<AblageErgebnis> | null = null;

async function lauf(actor: string, auswahl: Auswahl): Promise<AblageErgebnis> {
  const target = await loadArchiveTarget();
  const ergebnis: AblageErgebnis = { uebertragen: 0, fehler: 0 };
  if (!target?.enabled) return ergebnis;
  await rechnungenUebertragen(actor, target, auswahl, ergebnis);
  await eingaengeUebertragen(actor, target, auswahl, MAX_JE_LAUF, ergebnis);
  await db.update(schema.archiveTarget).set({ lastRunAt: new Date() }).where(eq(schema.archiveTarget.id, 1));
  return ergebnis;
}

async function rechnungenUebertragen(actor: string, target: ArchiveTarget, auswahl: Auswahl, ergebnis: AblageErgebnis) {
  for (const invoice of await kandidaten(target, auswahl)) {
    // Ein PDF, das im Dokumentenspeicher fehlt oder beschädigt ist, hält die übrigen Rechnungen nicht auf. Es zählt wie
    // ein gescheiterter Versand, damit es an der Rechnung und in den Einstellungen steht (#2835). Werfen kann nur der
    // Speicher, und den liest generatedPdf nur mit pdfSha256.
    const file = await fileFor(invoice, target.file).catch(async (error: unknown) => {
      console.error(`Ablage im Archiv: Datei der Rechnung ${invoice.number} nicht lesbar`, error);
      const pdf = { filename: dateiname(invoice, invoice.pdfSha256, "pdf"), sha256: invoice.pdfSha256! };
      await speichern(actor, target, invoice.id, pdf, { ok: false, httpStatus: null, error: PDF_UNLESBAR });
      ergebnis.fehler++;
      return null;
    });
    if (!file || (await schonAlsEingang(actor, target, invoice.id, file))) continue;
    if (!(await zielGilt(target))) return;
    const werte = {
      nummer: invoice.number,
      art: invoiceTitle(invoice.kind, invoice.variant, invoice.documentType),
      datum: invoice.issueDate,
      kunde: invoice.buyer?.name ?? "",
      dateiname: file.filename,
    };
    await weitergeben(actor, target, invoice.id, file, werte, ergebnis);
  }
}

/** Ein Anstoß ist vorgemerkt und hat noch nicht begonnen; weitere braucht es dann nicht */
// let: Merker zwischen Anstoß und Beginn des Laufs
let vorgemerkt = false;

/** Läuft schon ein Lauf, wartet der Aufruf auf ihn und startet danach einen eigenen, damit nichts doppelt geht. */
async function nacheinander(actor: string, auswahl: Auswahl): Promise<AblageErgebnis> {
  while (laufend) await laufend.catch(() => {});
  if (auswahl === "neu") vorgemerkt = false;
  laufend = lauf(actor, auswahl);
  try {
    return await laufend;
  } finally {
    laufend = null;
  }
}

/** Überträgt, was ansteht. `alle` wiederholt auch Dokumente nach MAX_VERSUCHE Fehlversuchen (Knopf „Jetzt übertragen“). */
export function deliverDocuments(actor: string, alle = false): Promise<AblageErgebnis> {
  return nacheinander(actor, alle ? "alle" : "faellig");
}

/** Für den stündlichen Hintergrundjob */
export async function runDueArchiveDeliveries(): Promise<AblageErgebnis | null> {
  const target = await loadArchiveTarget();
  if (!target?.enabled) return null;
  return deliverDocuments(ABLAGE_ACTOR);
}

/**
 * Nach dem Festschreiben oder einem Eingang gleich übertragen, ohne auf den stündlichen Lauf zu warten; Fehler stehen am
 * Dokument. Nur noch nie Versuchtes: Sonst verbrauchten viele Uploads nacheinander die Versuche eines Fehlschlags.
 */
export function deliverSoon(): void {
  if (vorgemerkt) return;
  vorgemerkt = true;
  void nacheinander(ABLAGE_ACTOR, "neu").catch((error: unknown) => console.error("Ablage im Archiv", error));
}

export type DeliveryStatus =
  | { status: "uebertragen"; deliveredAt: Date; httpStatus: number | null; link: string | null }
  | { status: "fehler"; lastAttemptAt: Date; httpStatus: number | null; error: string | null; attempts: number }
  | { status: "wartet" };

/**
 * Die Weitergabe an die eingestellte Adresse; sonst die letzte erfolgreiche an eine frühere, denn dort liegt die Kopie.
 * Fehlschläge an eine frühere Adresse wiederholt niemand mehr, sie zählen nicht.
 */
async function gespeicherterStand(target: ArchiveTarget | null, dokument: SQL): Promise<DeliveryStatus | null> {
  const d = schema.archiveDeliveries;
  // Ohne Ziel kein konstantes `false` im ORDER BY: Postgres lehnt eine Konstante dort ab
  const current = target ? sql`${d.url} = ${target.url}` : null;
  const [row] = await db
    .select()
    .from(d)
    .where(and(dokument, current ? or(current, eq(d.status, "uebertragen")) : eq(d.status, "uebertragen")))
    .orderBy(...(current ? [sql`${current} desc`] : []), sql`${d.status} = 'uebertragen' desc`, sql`${d.lastAttemptAt} desc`)
    .limit(1);
  if (row?.status === "uebertragen") return { status: "uebertragen", deliveredAt: row.deliveredAt!, httpStatus: row.httpStatus, link: row.link };
  if (row) return { status: "fehler", lastAttemptAt: row.lastAttemptAt, httpStatus: row.httpStatus, error: row.error, attempts: row.attempts };
  return null;
}

/** Stand an der Rechnung: übertragen, fehlgeschlagen oder wartet auf den nächsten Lauf; null, wenn sie nicht ins Archiv geht */
export async function deliveryForInvoice(invoice: {
  id: string;
  status: string;
  lockedAt: Date | null;
  lexofficeVoucherId: string | null;
}): Promise<DeliveryStatus | null> {
  const target = await loadArchiveTarget();
  const stand = await gespeicherterStand(target, eq(schema.archiveDeliveries.invoiceId, invoice.id));
  if (stand) return stand;
  const geht = target?.enabled && invoice.status === "final" && invoice.lockedAt && invoice.lockedAt >= target.since && !invoice.lexofficeVoucherId;
  return geht ? { status: "wartet" } : null;
}

/** Stand am Beleg, erkannt an seiner Datei; auch eine Weitergabe mit einer Rechnung zählt, ihr Fehlschlag nicht */
export async function deliveryForDocument(id: string): Promise<DeliveryStatus | null> {
  const [doc] = await db.select({ sha256: schema.documents.sha256 }).from(schema.documents).where(eq(schema.documents.id, id));
  if (!doc) return null;
  const d = schema.archiveDeliveries;
  const target = await loadArchiveTarget();
  const stand = await gespeicherterStand(target, and(eq(d.sha256, doc.sha256), or(isNull(d.invoiceId), eq(d.status, "uebertragen")))!);
  if (stand) return stand;
  const geht = target?.enabled && (await offeneEingaenge(target, "alle", 1, doc.sha256)).length > 0;
  return geht ? { status: "wartet" } : null;
}

/** Für die Einstellungen: das Ziel ohne Geheimnis und die letzten Fehlschläge */
export async function archiveTargetOverview() {
  return { ...(await archiveTargetSummary()), failed: await failedDeliveries() };
}

/** Letzte Fehlschläge an die eingestellte Adresse, Rechnungen und Eingangsdokumente */
async function failedDeliveries(limit = 5) {
  const target = await loadArchiveTarget();
  if (!target) return [];
  const rechnungen = await fehlgeschlageneRechnungen(target, limit);
  return [...rechnungen, ...(await fehlgeschlageneEingaenge(target, limit))]
    .sort((a, b) => b.lastAttemptAt.getTime() - a.lastAttemptAt.getTime())
    .slice(0, limit);
}

async function fehlgeschlageneRechnungen(target: ArchiveTarget, limit: number) {
  const d = schema.archiveDeliveries;
  const rows = await db
    .select({ invoiceId: schema.invoices.id, number: schema.invoices.number, error: d.error, attempts: d.attempts, lastAttemptAt: d.lastAttemptAt })
    .from(d)
    .innerJoin(schema.invoices, eq(schema.invoices.id, d.invoiceId))
    .where(and(eq(d.url, target.url), eq(d.status, "fehler")))
    .orderBy(sql`${d.lastAttemptAt} desc`)
    .limit(limit);
  return rows.map(({ number, ...row }) => ({ ...row, documentId: null, label: `Rechnung ${number}` }));
}
