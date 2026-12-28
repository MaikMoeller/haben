import { sql, type SQL } from "drizzle-orm";
import { db } from "../../db/index.ts";
import { loadFile } from "../../storage.ts";
import { zielGilt, type ArchiveTarget } from "./einstellungen.ts";
import { MAX_VERSUCHE, speichern, weitergeben, type AblageErgebnis, type Auswahl } from "./protokoll.ts";

/*
 * Eingangsdokumente für das Archiv (#1859): Belege, Bescheide aus dem Postfach, Verträge der Dauerbelege und Anhänge an
 * festgeschriebenen Rechnungen und Angeboten. Was zu schicken ist, ergibt sich wie bei den Rechnungen aus den Daten.
 * Erkannt wird ein Dokument an seiner Datei (SHA-256): Sie geht je Adresse einmal, auch wenn mehrere Einträge sie
 * nutzen oder ein gelöschter Beleg neu hochgeladen wird. Ein Löschen in Haben löscht im Archiv nichts.
 */

/** Fehlertext, wenn die Datei nicht lesbar ist; die Meldung des Speichers nennt Pfade des Servers */
const DATEI_UNLESBAR = "Datei fehlt im Dokumentenspeicher oder ist beschädigt";

interface Eingang extends Record<string, unknown> {
  sha256: string;
  filename: string;
  mime_type: string;
  art: "Beleg" | "Bescheid" | "Vertrag" | "Anhang";
  nummer: string;
  datum: string;
  kunde: string;
  /** Nur bei Belegen */
  document_id: string | null;
}

/** Kalendertag eines Zeitpunkts in deutscher Zeit */
const tag = (spalte: string) => sql.raw(`(${spalte} at time zone 'Europe/Berlin')::date`);

/**
 * Alles, was in Haben ankam, mit dem Zeitpunkt `am`. Belege aus einem Dauerbeleg und Neuerfassungen fehlen: Ihre Datei
 * kam mit dem Vertrag bzw. dem stornierten Beleg. Anhänge zählen erst ab dem Festschreiben, vorher lassen sie sich noch
 * austauschen.
 */
const quellen = (since: Date) => sql`
  select sha256, filename, mime_type, uploaded_at as am, 'Beleg' as art, invoice_number as nummer,
    coalesce(document_date, ${tag("uploaded_at")}) as datum, supplier_name as kunde, id as document_id
  from documents where recurring_document_id is null and replaces_document_id is null
  union all
  select sha256, filename, mime_type, fetched_at, 'Bescheid', '', ${tag("fetched_at")}, '', null
  from postfach_documents where not test
  union all
  select sha256, filename, mime_type, file_at, 'Vertrag', reference, ${tag("file_at")}, supplier_name, null
  from recurring_documents where sha256 is not null
  union all
  -- Ausgetauschte Verträge: zu senden nur, solange ein Beleg die Datei noch nutzt; ältere halten sie als Bestand fest
  select p.sha256, p.filename, p."mimeType", p."fileAt", 'Vertrag', r.reference, ${tag('p."fileAt"')}, r.supplier_name, null
  from recurring_documents r, jsonb_to_recordset(r.previous_files) as p(sha256 text, filename text, "mimeType" text, "fileAt" timestamptz)
  where p."fileAt" is null or p."fileAt" < ${since.toISOString()}::timestamptz or exists (select 1 from documents x where x.sha256 = p.sha256)
  union all
  select a.sha256, a.filename, a.mime_type, greatest(a.created_at, i.locked_at), 'Anhang', i.number, i.issue_date,
    coalesce(i.buyer ->> 'name', ''), null
  from invoice_attachments a join invoices i on i.id = a.invoice_id where i.status = 'final' and i.lexoffice_voucher_id is null
  union all
  select a.sha256, a.filename, a.mime_type, a.created_at, 'Anhang', i.number, i.issue_date, coalesce(i.buyer ->> 'name', ''), null
  from invoice_post_attachments a join invoices i on i.id = a.invoice_id where i.lexoffice_voucher_id is null
  union all
  select a.sha256, a.filename, a.mime_type, greatest(a.created_at, q.locked_at), 'Anhang', q.number, q.issue_date,
    coalesce(q.buyer ->> 'name', ''), null
  from quote_attachments a join quotes q on q.id = a.quote_id where q.status = 'final'`;

/**
 * Je Datei ihr erster Eingang, wenn er nach dem Einschalten liegt: Was vorher schon da war, bleibt Bestand, auch wenn es
 * neu verwendet wird (Dauerbeleg aus einem Beleg, Anhang an einer Korrektur). Ohne Zeitpunkt ist es Bestand. Nie zurück geht eine Datei, zu der es einen Beleg aus einem Archiv
 * gibt (externalSource, sonst liefe sie mit #1685 im Kreis), und nicht, was aus einem Umzug stammt.
 */
function eingaenge(since: Date): SQL {
  return sql`
    select * from (select distinct on (sha256) * from (${quellen(since)}) alle order by sha256, am nulls first) e
    where e.am >= ${since.toISOString()}::timestamptz
      and not exists (select 1 from documents x where x.sha256 = e.sha256 and (x.external_source is not null or x.lexoffice_voucher_id is not null))`;
}

/** Noch nicht übertragene Eingänge, älteste zuerst. Als übertragen gilt auch eine Datei, die mit einer Rechnung ging. */
export async function offeneEingaenge(target: ArchiveTarget, auswahl: Auswahl, limit: number, sha256?: string): Promise<Eingang[]> {
  if (!target.incoming || !target.incomingSince) return [];
  const erledigt = {
    neu: sql`z.invoice_id is null`,
    faellig: sql`z.invoice_id is null and z.attempts >= ${MAX_VERSUCHE}`,
    alle: sql`false`,
  }[auswahl];
  const rows = await db.execute<Eingang>(sql`
    select e.sha256, e.filename, e.mime_type, e.art, coalesce(e.nummer, '') as nummer, e.datum::text as datum, e.kunde, e.document_id
    from (${eingaenge(target.incomingSince)}) e
    where not exists (
      select 1 from archive_deliveries z
      where z.url = ${target.url} and z.sha256 = e.sha256 and (z.status = 'uebertragen' or (${erledigt}))
    )
    ${sha256 ? sql`and e.sha256 = ${sha256}` : sql``}
    order by e.am
    limit ${limit}`);
  return [...rows];
}

/** Überträgt die offenen Eingänge; eine unlesbare Datei zählt wie ein gescheiterter Versand und hält die übrigen nicht auf */
export async function eingaengeUebertragen(actor: string, target: ArchiveTarget, auswahl: Auswahl, limit: number, ergebnis: AblageErgebnis) {
  for (const eingang of await offeneEingaenge(target, auswahl, limit)) {
    const { sha256, filename, mime_type: mimeType } = eingang;
    const bytes = await loadFile(sha256).catch(async (error: unknown) => {
      console.error(`Ablage im Archiv: Datei ${sha256.slice(0, 12)} nicht lesbar`, error);
      await speichern(actor, target, null, { filename, sha256 }, { ok: false, httpStatus: null, error: DATEI_UNLESBAR });
      ergebnis.fehler++;
      return null;
    });
    if (!bytes) continue;
    if (!(await zielGilt(target, true))) return;
    const werte = { nummer: eingang.nummer, art: eingang.art, datum: eingang.datum, kunde: eingang.kunde, dateiname: filename };
    await weitergeben(actor, target, null, { bytes: new Uint8Array(bytes), filename, mimeType, sha256 }, werte, ergebnis);
  }
}

/** Fehlschläge an die eingestellte Adresse, deren Dokument es noch gibt; ein gelöschter Beleg wird nicht wiederholt */
export async function fehlgeschlageneEingaenge(target: ArchiveTarget, limit: number) {
  if (!target.incoming || !target.incomingSince) return [];
  const rows = await db.execute<{ document_id: string | null; label: string; error: string | null; attempts: number; last_attempt_at: string }>(sql`
    select e.document_id, d.filename as label, d.error, d.attempts, d.last_attempt_at
    from archive_deliveries d join (${eingaenge(target.incomingSince)}) e on e.sha256 = d.sha256
    where d.invoice_id is null and d.url = ${target.url} and d.status = 'fehler'
      and not exists (select 1 from archive_deliveries u where u.url = d.url and u.sha256 = d.sha256 and u.status = 'uebertragen')
    order by d.last_attempt_at desc
    limit ${limit}`);
  return [...rows].map((row) => ({
    invoiceId: null,
    documentId: row.document_id,
    label: row.label,
    error: row.error,
    attempts: row.attempts,
    lastAttemptAt: new Date(row.last_attempt_at),
  }));
}
