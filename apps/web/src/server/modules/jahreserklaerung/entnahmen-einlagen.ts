import { ACCOUNTS, STEUER_KONTEN, type Kontenrahmen } from "@haben/core";
import { and, eq, gte, inArray, lte, or, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { loadCompany, wirtschaftsjahrDerFirma } from "../stammdaten/index.ts";

/** Entnahmen und Einlagen laut Journal (Privatkonten), je Buchung in deren Kontenrahmen, damit ein Wechsel das Vorjahr nicht verfälscht */
export async function privateMovements(year: number) {
  // Jahr der Bücher: Wirtschaftsjahr der Firma (#2880)
  const wj = wirtschaftsjahrDerFirma(await loadCompany(), year);
  const rows = await db
    .select({
      kontenrahmen: schema.journalEntries.kontenrahmen,
      account: schema.journalLines.account,
      saldo: sql<string>`coalesce(sum(${schema.journalLines.debit} - ${schema.journalLines.credit}), 0)`,
    })
    .from(schema.journalLines)
    .innerJoin(schema.journalEntries, eq(schema.journalEntries.id, schema.journalLines.entryId))
    .where(
      and(
        gte(schema.journalEntries.date, wj.von),
        lte(schema.journalEntries.date, wj.bis),
        or(
          ...(["SKR03", "SKR04"] as const).map((kr) =>
            and(
              eq(schema.journalEntries.kontenrahmen, kr),
              inArray(schema.journalLines.account, [
                ACCOUNTS[kr].privatentnahmen,
                ACCOUNTS[kr].spenden,
                STEUER_KONTEN[kr].privatsteuern,
                ACCOUNTS[kr].privateinlagen,
              ]),
            ),
          ),
        ),
      ),
    )
    .groupBy(schema.journalEntries.kontenrahmen, schema.journalLines.account);
  const saldo = (konto: (kr: Kontenrahmen) => string) => rows.filter((r) => r.account === konto(r.kontenrahmen)).reduce((sum, r) => sum + Number(r.saldo), 0);
  // Private Steuern vom Geschäftskonto (Privatsteuern, steuerzahlung.ts) sind Entnahmen, ihre Erstattungen mindern sie.
  // Übersteigen die Erstattungen die Zahlungen, ist der Rest eine Einlage: Die Anlage EÜR kennt keine negativen Entnahmen.
  const privatsteuern = saldo((kr) => STEUER_KONTEN[kr].privatsteuern);
  // Private Spenden (Zuwendungen, Spenden) sind Entnahmen wie jede andere
  const entnahmen = saldo((kr) => ACCOUNTS[kr].privatentnahmen) + saldo((kr) => ACCOUNTS[kr].spenden) + Math.max(0, privatsteuern);
  const einlagen = -saldo((kr) => ACCOUNTS[kr].privateinlagen) + Math.max(0, -privatsteuern);
  // Ebenso, wenn Stornos von Buchungen aus dem Vorjahr überwiegen: Der Rest zählt auf der anderen Seite. Sind beide Seiten
  // negativ, verrechnen sie sich dabei
  const einlagenMitRest = einlagen + Math.max(0, -entnahmen);
  return {
    entnahmen: Math.max(0, entnahmen) + Math.max(0, -einlagenMitRest),
    einlagen: Math.max(0, einlagenMitRest),
  };
}
