import { type AnyColumn, sql } from "drizzle-orm";
import { schema } from "./db/index.ts";

/**
 * Name des Zugangs zu einer Konto-ID in Listen und Protokollen, in einer Abfrage mit leftJoin auf `user`. Einen entfernten
 * Inhaber (#3937) nennt sonst nur seine ID; sein letzter Name steht im Audit-Log. `name`: Spalte aus einem Alias von `user`.
 */
export const zugangName = (id: AnyColumn, name: AnyColumn = schema.user.name) => sql<string | null>`coalesce(${name}, (
  select entfernt.old_value->>'name' from audit_log entfernt
  where entfernt.table_name = 'user' and entfernt.action = 'DELETE' and entfernt.row_id = ${id}
  order by entfernt.seq desc limit 1))`;
