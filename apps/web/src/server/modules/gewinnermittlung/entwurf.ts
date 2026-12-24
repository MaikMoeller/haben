import { legacyAdvanceOpening } from "../rechnungen/index.ts";
import { ACCOUNTS, carriesForward, geldkonto, isPrivateAccount, postenOf, type Kontenrahmen, type Uebergangskorrektur } from "@haben/core";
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
  const kr = company.kontenrahmen;
  // Bilanzjahr und Vorjahr sind Wirtschaftsjahre der Firma (#2880)
  const beginn = wirtschaftsjahrDerFirma(company, data.year).von;
  const alle = data.kind === "direkt" ? [] : await bestaendeVor(q, beginn);
  const balances = alle.filter((r) => r.kontenrahmen === kr).map(({ account, saldo, name }) => ({ account, saldo, name }));
  const hinweise = ["Ergänze fehlende Bestände anhand deiner Unterlagen. Prüfe jede steuerliche Übergangskorrektur."];
  const banken = await bankstaende(q, wirtschaftsjahrDerFirma(company, data.year - 1).bis);
  for (const { bank, grund } of banken) if (grund) hinweise.push(`${bank.name}: ${grund} Bestand anhand des Kontoauszugs ergänzen.`);
  for (const [account, stand] of geldbestaende(kr, banken)) {
    if (stand === null) continue;
    const vorhanden = balances.find((r) => r.account === account);
    if (vorhanden) vorhanden.saldo = stand;
    else balances.push({ account, saldo: stand, name: accountName(kr, account) });
  }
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
    frueher: fruehererKontenrahmen(kr, alle, banken),
    corrections,
    names: knownAccounts(company.kontenrahmen),
    vorjahr: data.kind === "wechsel" ? { year: data.year - 1, abgeschlossen: await euerVorjahrAbgeschlossen(q, data.year) } : null,
    hinweise,
    hindernisse: await einstiegHindernisse(q, company, data, today),
    stand: await buchungsstand(q),
  };
}

type Bestand = { account: string; saldo: number; name: string };

/** Salden der Bestandskonten vor dem Bilanzbeginn, je Kontenrahmen der Buchung; ohne Kapital-, Privat- und Vortragskonten */
async function bestaendeVor(q: Db | Tx, beginn: string): Promise<(Bestand & { kontenrahmen: Kontenrahmen })[]> {
  const e = schema.journalEntries,
    l = schema.journalLines;
  const rows = await q
    .select({ kontenrahmen: e.kontenrahmen, account: l.account, saldo: sql<string>`sum(${l.debit}-${l.credit})` })
    .from(l)
    .innerJoin(e, eq(e.id, l.entryId))
    .where(lt(e.date, beginn))
    .groupBy(e.kontenrahmen, l.account)
    .orderBy(l.account);
  return rows
    .filter(
      ({ kontenrahmen: kr, account, saldo }) =>
        carriesForward(kr, account) &&
        !account.startsWith("9") &&
        !isPrivateAccount(kr, account) &&
        postenOf(kr, account) !== "passiva.A" &&
        Number(saldo) !== 0,
    )
    .map((r) => ({ ...r, saldo: Number(r.saldo), name: accountName(r.kontenrahmen, r.account) }));
}

/**
 * Bestände aus einem früheren Kontenrahmen (#3858): Der Entwurf rechnet sie nicht um, er nennt sie nur. Ein Geldkonto mit
 * bekanntem Kontostand fehlt hier, denn der steht schon auf dem heutigen Konto.
 */
function fruehererKontenrahmen(
  heute: Kontenrahmen,
  alle: Awaited<ReturnType<typeof bestaendeVor>>,
  banken: Awaited<ReturnType<typeof bankstaende>>,
): BilanzEntwurf["frueher"] {
  const offen = alle.filter((r) => r.kontenrahmen !== heute && (geldbestaende(r.kontenrahmen, banken).get(r.account) ?? null) === null);
  const kontenrahmen = offen[0]?.kontenrahmen;
  return kontenrahmen ? { kontenrahmen, balances: offen.map(({ account, saldo, name }) => ({ account, saldo, name })) } : null;
}

async function bankstaende(q: Db | Tx, tag: string) {
  const banken = await q
    .select()
    .from(schema.bankAccounts)
    .where(and(isNull(schema.bankAccounts.excludedAt), ne(schema.bankAccounts.purpose, "privat")));
  // Nacheinander: `q` ist meist eine Transaktion
  const staende: ({ bank: (typeof banken)[number] } & Awaited<ReturnType<typeof kontoStandAm>>)[] = [];
  for (const bank of banken) staende.push({ bank, ...(await kontoStandAm(bank.id, tag, q)) });
  return staende;
}

/** Summe der Kontostände je Sachkonto; null, wenn einer davon fehlt */
function geldbestaende(kr: Kontenrahmen, banken: Awaited<ReturnType<typeof bankstaende>>): Map<string, number | null> {
  const konten = new Map<string, number | null>();
  for (const { bank, stand } of banken) {
    const account = geldkonto(kr, bank),
      bisher = konten.get(account);
    konten.set(account, bisher === null || stand === null ? null : (bisher ?? 0) + stand);
  }
  return konten;
}

export interface BilanzEntwurf {
  year: number;
  kind: "wechsel" | "direkt";
  company: Awaited<ReturnType<typeof loadCompany>>;
  balances: Bestand[];
  /** Bestände aus dem Kontenrahmen vor einem Wechsel, nicht übernommen; null ohne solche */
  frueher: { kontenrahmen: Kontenrahmen; balances: Bestand[] } | null;
  corrections: Uebergangskorrektur[];
  names: Record<string, string>;
  vorjahr: { year: number; abgeschlossen: boolean } | null;
  hinweise: string[];
  hindernisse: string[];
  stand: string;
}
