import { legacyAdvanceOpening } from "../rechnungen/index.ts";
import { ACCOUNTS, carriesForward, geldkonto, isPrivateAccount, postenOf, type Uebergangskorrektur } from "@haben/core";
import { and, eq, isNull, lt, ne, sql } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { loadCompany, wirtschaftsjahrDerFirma } from "../stammdaten/index.ts";
import { accountName, knownAccounts } from "../buchhaltung/index.ts";
import { kontoStandAm } from "../bank/index.ts";
import { refreshOwnAccountNames } from "../eigene-konten/index.ts";
import { bilanzBeginnSchema } from "./eingabe.ts";
import { einstiegHindernisse, euerVorjahrAbgeschlossen } from "./pruefung.ts";
import { buchungsstand } from "./stand.ts";

type Beginn = { year: number; kind: "wechsel" | "direkt" };
/** Lesender, neu erzeugbarer Entwurf; eine offene EÜR sperrt nur das Festschreiben. */
export async function bilanzEntwurf(input: Beginn, today: string, q?: Db | Tx): Promise<BilanzEntwurf> {
  const data = bilanzBeginnSchema.parse(input);
  if (!q)
    return db.transaction(async (tx) => {
      await tx.execute(sql`set transaction isolation level repeatable read`);
      return bilanzEntwurf(data, today, tx);
    });
  await refreshOwnAccountNames(q);
  const company = await loadCompany(q);
  // Bilanzjahr und Vorjahr sind Wirtschaftsjahre der Firma (#2880)
  const beginn = wirtschaftsjahrDerFirma(company, data.year).von;
  const e = schema.journalEntries,
    l = schema.journalLines;
  const rows =
    data.kind === "direkt"
      ? []
      : await q
          .select({ account: l.account, saldo: sql<string>`sum(${l.debit}-${l.credit})` })
          .from(l)
          .innerJoin(e, eq(e.id, l.entryId))
          .where(and(lt(e.date, beginn), eq(e.kontenrahmen, company.kontenrahmen)))
          .groupBy(l.account);
  const balances = rows
    .filter(
      (r) =>
        carriesForward(company.kontenrahmen, r.account) &&
        !r.account.startsWith("9") &&
        !isPrivateAccount(company.kontenrahmen, r.account) &&
        postenOf(company.kontenrahmen, r.account) !== "passiva.A" &&
        Number(r.saldo) !== 0,
    )
    .map((r) => ({ account: r.account, saldo: Number(r.saldo), name: accountName(company.kontenrahmen, r.account) }));
  const hinweise = ["Ergänze fehlende Bestände anhand deiner Unterlagen. Prüfe jede steuerliche Übergangskorrektur."];
  await bankbestaende(q, company.kontenrahmen, wirtschaftsjahrDerFirma(company, data.year - 1).bis, balances, hinweise);
  if (data.kind === "wechsel") {
    for (const [account, saldo] of await legacyAdvanceOpening(data.year, beginn, company.kontenrahmen, q)) {
      const vorhanden = balances.find((r) => r.account === account);
      if (vorhanden) vorhanden.saldo += saldo;
      else balances.push({ account, saldo, name: accountName(company.kontenrahmen, account) });
    }
  }
  const corrections: Uebergangskorrektur[] = [];
  if (data.kind === "wechsel") {
    const k = ACCOUNTS[company.kontenrahmen];
    for (const r of balances) {
      if (r.saldo !== 0 && (r.account === k.forderungen || r.account === k.verbindlichkeiten || r.account === k.erhalteneAnzahlungen))
        corrections.push({ bezeichnung: accountName(company.kontenrahmen, r.account), betrag: r.saldo, begruendung: "" });
    }
  }
  return {
    ...data,
    company,
    balances: balances.filter((r) => r.saldo !== 0),
    corrections,
    names: knownAccounts(company.kontenrahmen),
    vorjahr: data.kind === "wechsel" ? { year: data.year - 1, abgeschlossen: await euerVorjahrAbgeschlossen(q, data.year) } : null,
    hinweise,
    hindernisse: await einstiegHindernisse(q, company, data, today),
    stand: await buchungsstand(q),
  };
}

async function bankbestaende(
  q: Db | Tx,
  kr: Awaited<ReturnType<typeof loadCompany>>["kontenrahmen"],
  tag: string,
  balances: BilanzEntwurf["balances"],
  hinweise: string[],
): Promise<void> {
  const banken = await q
    .select()
    .from(schema.bankAccounts)
    .where(and(isNull(schema.bankAccounts.excludedAt), ne(schema.bankAccounts.purpose, "privat")));
  const konten = new Map<string, { betrag: number; vollstaendig: boolean }>();
  for (const bank of banken) {
    const account = geldkonto(kr, bank),
      stand = await kontoStandAm(bank.id, tag, q);
    const bisher = konten.get(account) ?? { betrag: 0, vollstaendig: true };
    konten.set(account, { betrag: bisher.betrag + (stand.stand ?? 0), vollstaendig: bisher.vollstaendig && stand.stand !== null });
    if (stand.grund) hinweise.push(`${bank.name}: ${stand.grund} Bestand anhand des Kontoauszugs ergänzen.`);
  }
  for (const [account, stand] of konten) {
    if (!stand.vollstaendig) continue;
    const vorhanden = balances.find((r) => r.account === account);
    if (vorhanden) vorhanden.saldo = stand.betrag;
    else balances.push({ account, saldo: stand.betrag, name: accountName(kr, account) });
  }
}

export interface BilanzEntwurf {
  year: number;
  kind: "wechsel" | "direkt";
  company: Awaited<ReturnType<typeof loadCompany>>;
  balances: { account: string; saldo: number; name: string }[];
  corrections: Uebergangskorrektur[];
  names: Record<string, string>;
  vorjahr: { year: number; abgeschlossen: boolean } | null;
  hinweise: string[];
  hindernisse: string[];
  stand: string;
}
