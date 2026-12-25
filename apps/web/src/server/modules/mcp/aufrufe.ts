import { desc, eq, lt } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import type { McpAccess } from "./tokens.ts";

/** Protokoll der Aufrufe so lange aufheben */
const CALL_RETENTION_DAYS = 90;

/** Ein Werkzeug- oder API-Aufruf ins Protokoll, ohne Eingaben und Ergebnis; Älteres als 90 Tage fällt dabei weg */
export async function recordMcpCall(access: McpAccess, tool: string, ok: boolean, durationMs: number, now = new Date()): Promise<void> {
  await db.insert(schema.mcpCalls).values({ at: now, tokenId: access.tokenId, tool, ok, durationMs: Math.round(durationMs) });
  await db.delete(schema.mcpCalls).where(lt(schema.mcpCalls.at, new Date(now.getTime() - CALL_RETENTION_DAYS * 86_400_000)));
}

/** Letzte Werkzeugaufrufe für die Einstellungen */
export async function recentMcpCalls(limit = 20) {
  return db
    .select({
      id: schema.mcpCalls.id,
      at: schema.mcpCalls.at,
      tool: schema.mcpCalls.tool,
      ok: schema.mcpCalls.ok,
      durationMs: schema.mcpCalls.durationMs,
      client: schema.mcpTokens.name,
    })
    .from(schema.mcpCalls)
    .innerJoin(schema.mcpTokens, eq(schema.mcpTokens.id, schema.mcpCalls.tokenId))
    .orderBy(desc(schema.mcpCalls.at), desc(schema.mcpCalls.id))
    .limit(limit);
}
