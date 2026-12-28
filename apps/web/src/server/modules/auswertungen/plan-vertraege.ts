import { and, eq, isNotNull, or } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import type { IstQuelle } from "./plan-quellen.ts";

/** Dauerbeleg, wiederkehrende Rechnung oder Darlehen hinter Beleg, Rechnung oder Zuordnung, auch nach Storno und neu Erfassen (#3933) */
export async function vertraegeLaden(q: Db | Tx = db): Promise<(quelle: Partial<IstQuelle>) => string | null> {
  const { documents: d, invoices: i, allocations: z } = schema;
  const belege = await q
    .select({ id: d.id, vertrag: d.recurringDocumentId, davor: d.replacesDocumentId })
    .from(d)
    .where(or(isNotNull(d.recurringDocumentId), isNotNull(d.replacesDocumentId)));
  const rechnungen = await q
    .select({ id: i.id, vertrag: i.recurringId, korrigiert: i.correctsId, ersetzt: i.replacesInvoiceId })
    .from(i)
    .where(or(isNotNull(i.recurringId), isNotNull(i.correctsId), isNotNull(i.replacesInvoiceId)));
  const zinsen = await q
    .select({ id: z.id, vertrag: z.loanId })
    .from(z)
    .where(and(isNotNull(z.loanId), eq(z.loanPart, "zins")));
  const jeId = new Map<string, { vertrag: string | null; davor: string | null }>([
    ...belege.map((b) => [b.id, b] as const),
    ...rechnungen.map((r) => [r.id, { vertrag: r.vertrag, davor: r.korrigiert ?? r.ersetzt }] as const),
    ...zinsen.map((x) => [x.id, { vertrag: x.vertrag, davor: null }] as const),
  ]);
  const vertragVon = (id: string | null | undefined): string | null => {
    const vorgang = id ? jeId.get(id) : undefined;
    return vorgang ? (vorgang.vertrag ?? vertragVon(vorgang.davor)) : null;
  };
  return ({ belegId, rechnungId, zuordnungId }) => vertragVon(belegId) ?? vertragVon(rechnungId) ?? vertragVon(zuordnungId);
}
