import { INHABERKAPITAL, uebergangsgewinn } from "@haben/core";
import { eq, sql } from "drizzle-orm";
import type { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { openBooks, post } from "../buchhaltung/index.ts";
import { lockCash } from "../bank/index.ts";
import { refreshOwnAccountNames } from "../eigene-konten/index.ts";
import { bilanzFestschreibenSchema, GewinnermittlungError } from "./eingabe.ts";
import { einstiegHindernisse, pruefeBestaende } from "./pruefung.ts";
import { buchungsstand } from "./stand.ts";
import { wirtschaftsjahrDerFirma } from "../stammdaten/index.ts";

/** Kasse vor Audit-Kette wie bei jeder Eröffnung; alles wird gemeinsam festgeschrieben oder zurückgerollt. */
export async function bilanzFestschreiben(actor: string, input: z.input<typeof bilanzFestschreibenSchema>, today: string): Promise<void> {
  const data = bilanzFestschreibenSchema.parse(input);
  await withActor(actor, async (tx) => {
    await lockCash(tx);
    await tx.execute(sql`select haben_lock_audit_chain()`);
    const company = await openBooks(tx);
    if ((await buchungsstand(tx)) !== data.stand) throw new GewinnermittlungError("Der Stand hat sich seit dem Entwurf geändert. Bitte neu laden und prüfen.");
    const hindernisse = await einstiegHindernisse(tx, company, data, today);
    if (hindernisse.length) throw new GewinnermittlungError(hindernisse.join(" "));
    await refreshOwnAccountNames(tx);
    pruefeBestaende(company.kontenrahmen, data.balances);
    const balances = data.balances.filter((r) => r.saldo !== 0);
    const kapital = -balances.reduce((sum, r) => sum + r.saldo, 0);
    const zeilen = [...balances, { account: INHABERKAPITAL[company.kontenrahmen], saldo: kapital }].filter((r) => r.saldo !== 0);
    const id = crypto.randomUUID();
    const openingEntryId = zeilen.length
      ? await post(tx, company, {
          // Eröffnung am ersten Tag des Bilanzjahres, eines Wirtschaftsjahres der Firma (#2880)
          date: wirtschaftsjahrDerFirma(company, data.year).von,
          description: data.kind === "wechsel" ? "Eröffnungsbilanz beim Wechsel von EÜR zur Bilanz" : "Geprüfte Eröffnungsbilanz beim direkten Bilanzstart",
          sourceType: "eroeffnung",
          sourceId: id,
          lines: zeilen.map((r) => ({ account: r.account, debit: Math.max(r.saldo, 0), credit: Math.max(-r.saldo, 0), taxCode: null })),
        })
      : null;
    if (data.kind === "wechsel") {
      // Die bestehende Jahressperre schützt das zuvor vermerkte EÜR-Jahr, keine eigene Tagessperre.
      await tx
        .insert(schema.yearClosings)
        .values({ year: data.year - 1 })
        .onConflictDoNothing();
    }
    await tx.insert(schema.accountingTransitions).values({
      id,
      year: data.year,
      kind: data.kind,
      openingEntryId,
      balances,
      corrections: data.corrections,
    });
    await tx.update(schema.company).set({ bilanzAbJahr: data.year, bilanzEinstieg: data.kind }).where(eq(schema.company.id, 1));
  });
}

/** Nur die dokumentierte EÜR-Überleitung wirkt außerbilanziell; ein direkter Bilanzstart hat keine. */
export async function bilanzUebergangsgewinn(year: number, q: Db | Tx = db): Promise<number> {
  const [beginn] = await q.select().from(schema.accountingTransitions).limit(1);
  return beginn?.kind === "wechsel" && beginn.year === year ? uebergangsgewinn(beginn.corrections) : 0;
}
