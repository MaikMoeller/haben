import { eq, sql } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";

/*
 * Stand eines Entwurfs von Rechnung, Angebot und Lieferschein. Speichern und Festschreiben sind im Browser zwei Aufrufe;
 * dazwischen kann ein zweiter Tab oder die REST-API den Entwurf ändern. Das Festschreiben bekommt den Stand, den das
 * Formular zeigt, und bricht unter der Sperre des Entwurfs ab, wenn er nicht mehr gilt. Ebenso das Speichern direkt vor
 * dem Festschreiben, sonst überschriebe es die Änderung des anderen Tabs ungesehen. Ändern über die
 * REST-API nennt den Stand, den es gelesen hat, und beginnt sonst von vorn (api/draft-changed.ts). Ohne Stand (MCP,
 * Serienrechnung) bleibt beides wie bisher.
 *
 * Der Stand ist ein Hash aus `xmin` der Zeile, also der Transaktion, die sie zuletzt geschrieben hat (wie bei der
 * Umsatzsteuer-Voranmeldung, vat.ts), und den Anhängen: Die stehen in eigenen Tabellen, ohne die Zeile zu schreiben.
 * Positionen schreibt nur das Speichern, und das schreibt immer auch die Zeile. Bei einer Schlussrechnung zählen dazu die
 * festgeschriebenen Korrekturen der abgezogenen Abschläge: Sie ändern den Abzug, ohne den Entwurf zu schreiben (#3861).
 */

export type DraftKind = "rechnung" | "angebot" | "lieferschein";

function versionSql(kind: DraftKind, id: string) {
  switch (kind) {
    case "rechnung": {
      const a = schema.invoiceAttachments;
      return sql`select md5(${schema.invoices}.xmin::text || ':' || coalesce((select string_agg(${a.id}::text, ',' order by ${a.id})
        from ${a} where ${eq(a.invoiceId, schema.invoices.id)}), '') || coalesce((select ':' || string_agg(distinct k.id::text, ',' order by k.id::text)
        from invoice_lines l join invoices k on k.corrects_id = l.deduction_of and k.kind = 'korrektur' and k.status = 'final'
        where l.invoice_id = ${schema.invoices}.id), '')) as version from ${schema.invoices} where ${eq(schema.invoices.id, id)}`;
    }
    case "angebot": {
      const a = schema.quoteAttachments;
      return sql`select md5(${schema.quotes}.xmin::text || ':' || coalesce((select string_agg(${a.id}::text, ',' order by ${a.id})
        from ${a} where ${eq(a.quoteId, schema.quotes.id)}), '')) as version from ${schema.quotes} where ${eq(schema.quotes.id, id)}`;
    }
    case "lieferschein":
      return sql`select md5(${schema.deliveryNoteDrafts}.xmin::text || ':') as version from ${schema.deliveryNoteDrafts}
        where ${eq(schema.deliveryNoteDrafts.id, id)}`;
  }
}

/** Stand des Entwurfs; null, wenn es ihn nicht gibt. In einer Transaktion nach dem Schreiben gelesen ist es deren eigener */
export async function draftVersion(q: Db | Tx, kind: DraftKind, id: string): Promise<string | null> {
  const [row] = await q.execute<{ version: string }>(versionSql(kind, id));
  return row?.version ?? null;
}

/**
 * Inhalt eines Entwurfs mit dem Stand, zu dem er passt: Ist der Stand vor und nach dem Lesen derselbe, hat dazwischen
 * niemand geschrieben; sonst wird neu gelesen. Nach drei Versuchen gilt der Stand von davor, das Festschreiben bricht dann ab.
 */
export async function withDraftVersion<T>(kind: DraftKind, id: string, read: () => Promise<T>, attempt = 1): Promise<{ version: string | null; result: T }> {
  const version = await draftVersion(db, kind, id);
  const result = await read();
  if (attempt === 3 || (await draftVersion(db, kind, id)) === version) return { version, result };
  return withDraftVersion(kind, id, read, attempt + 1);
}

/** Hat seit `version` jemand den Entwurf geändert, festgeschrieben oder gelöscht? */
export const draftChangedSince = async (kind: DraftKind, id: string, version: string) => (await draftVersion(db, kind, id)) !== version;

export const DRAFT_CHANGED =
  "Der Entwurf wurde zwischenzeitlich geändert. Lade die Seite neu und prüfe ihn, bevor du festschreibst; was du hier noch nicht gespeichert hast, geht dabei verloren.";

/** Unter der Sperre des Entwurfs aufrufen (lockDraft), vor dem ersten Schreiben; ohne erwarteten Stand prüft es nichts */
export async function assertDraftVersion(tx: Tx, kind: DraftKind, id: string, expected: string | undefined, error: (message: string) => Error) {
  if (expected === undefined) return;
  if ((await draftVersion(tx, kind, id)) !== expected) throw error(DRAFT_CHANGED);
}
