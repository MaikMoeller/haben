import type { DarlehenTeil, Kontenrahmen } from "@haben/core";
import { and, eq, inArray } from "drizzle-orm";
import { darlehenTeile } from "../../../lib/konto-nummer.ts";
import { db, schema } from "../../db/index.ts";

type Loan = Pick<typeof schema.loans.$inferSelect, "id" | "lender" | "term" | "purpose" | "interestOwnAccountId">;

/** Konto je Teil der Rate für die Auswahl beim Buchen; Zinsen auf dem eigenen Zinskonto, wenn der Kontenrahmen es kennt */
export async function darlehenTeilKonten(loans: readonly Loan[], kontenrahmen: Kontenrahmen): Promise<Map<string, Record<DarlehenTeil, string>>> {
  const ids = loans.flatMap((l) => l.interestOwnAccountId ?? []);
  const eigene = ids.length
    ? await db
        .select({ id: schema.ownAccounts.id, account: schema.ownAccounts.account })
        .from(schema.ownAccounts)
        .where(and(inArray(schema.ownAccounts.id, ids), eq(schema.ownAccounts.kontenrahmen, kontenrahmen)))
    : [];
  const nummern = new Map(eigene.map((k) => [k.id, k.account]));
  return new Map(
    loans.map((l) => [l.id, darlehenTeile({ geber: l.lender, laufzeit: l.term, zweck: l.purpose }, kontenrahmen, nummern.get(l.interestOwnAccountId ?? ""))]),
  );
}
