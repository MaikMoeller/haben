import { INTERNAL_PROVIDERS, type MovementComponent } from "@haben/import";
import { and, eq, notInArray } from "drizzle-orm";
import { db, schema, type Tx } from "../../db/index.ts";
import { unter } from "./auto-umsaetze.ts";

/** Woher ein Umsatz aus einer externen Quelle kam, mit den Kennungen, unter denen der Dienst ihn geliefert hat */
interface ExterneHerkunft {
  provider: string;
  externalAccountId: string;
  sourceEventId: string;
  /** main: der Betrag der Bewegung, fee: ihre Gebühr; beide tragen dieselbe sourceEventId */
  component: MovementComponent;
}

/**
 * Herkunft der Umsätze, die ein Dienst über die REST-API geliefert hat (externe-quellen.ts), je Umsatz; alle anderen
 * fehlen, auch die aus den eigenen Abrufen von Haben (`INTERNAL_PROVIDERS`). Dazu zählt ein Umsatz, den eine Person nach
 * einem Konflikt als weiteren übernommen hat (import-konflikt.ts): Der Dienst hat ihn unter denselben Kennungen geliefert
 * wie den bisherigen.
 */
export async function externeHerkunft(umsatzIds: readonly string[], q: Tx | typeof db = db): Promise<Map<string, ExterneHerkunft>> {
  const m = schema.importMovements;
  const s = schema.importSources;
  const r = schema.importResolutions;
  const herkunft = { provider: s.provider, externalAccountId: s.externalAccountId, sourceEventId: m.sourceEventId, component: m.component };
  const extern = notInArray(s.provider, [...INTERNAL_PROVIDERS]);
  const geliefert = await q
    .select({ id: m.transactionId, ...herkunft })
    .from(m)
    .innerJoin(s, eq(s.id, m.sourceId))
    .where(and(unter(m.transactionId, umsatzIds), extern));
  const uebernommen = await q
    .select({ id: r.transactionId, ...herkunft })
    .from(r)
    .innerJoin(schema.importConflicts, eq(schema.importConflicts.id, r.conflictId))
    .innerJoin(m, eq(m.id, schema.importConflicts.movementId))
    .innerJoin(s, eq(s.id, m.sourceId))
    .where(and(unter(r.transactionId, umsatzIds), extern));
  return new Map([...geliefert, ...uebernommen].map(({ id, ...rest }) => [id!, rest]));
}
