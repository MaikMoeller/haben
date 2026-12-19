import { createHash } from "node:crypto";
import { isValidIban, type Cents } from "@haben/core";
import { normalizeIban, normalizeText } from "../text.ts";
import type { PapierkramBankAccount, PapierkramBankTransaction, PapierkramExportBankRow } from "./types.ts";

export type { PapierkramBankAccount, PapierkramBankTransaction };

function text(value: string | null | undefined): string | null {
  const t = normalizeText(value ?? "");
  return t === "" ? null : t;
}

function accountKind(account: PapierkramBankAccount | undefined): PapierkramBankTransaction["accountKind"] {
  const name = (account?.name ?? "").toLowerCase();
  if (name.includes("paypal")) return "paypal";
  if (name.includes("sumup") || name.includes("kasse") || name.includes("bar")) return "offline";
  return "bank";
}

function externalIdOf(row: PapierkramExportBankRow): string {
  const instref = text(row.instref);
  if (instref) return instref;
  return createHash("sha256")
    .update(
      [row.accountId, row.date, String(row.amount), row.purpose, row.counterpartyName, row.counterpartyIban, row.balanceAt, row.importedAt, row.status].join(
        "|",
      ),
      "utf8",
    )
    .digest("hex");
}

/**
 * Bildet Kontoumsätze auf Archivzeilen ab (wie sevDesk → legacy_bank_transactions). Ohne ID-Spalte in
 * Bankverbindungen.csv werden die Konten der Reihe nach den Umsatz-Kennungen zugeordnet, wenn es genauso viele sind;
 * dann nur mit Namen, ohne IBAN und Kontoart.
 */
export function mapPapierkramBankTransactions(rows: PapierkramExportBankRow[], accounts: PapierkramBankAccount[]): PapierkramBankTransaction[] {
  const byId = new Map(accounts.filter((a) => a.id).map((a) => [a.id, a]));
  // Annahme ohne ID-Spalte in Bankverbindungen.csv: Die Konten stehen in der Reihenfolge der Kennungen in den Umsätzen
  // (#3026). Sonst bleiben Name und IBAN unbekannt und die Kennung steht als „Konto …“ da. Die IBAN übernimmt die
  // Annahme nicht: Ein falscher Name fällt im Archiv auf, eine falsche IBAN am Umsatz nicht.
  // Ebenso nicht die Kontoart: Ein falsches PayPal-Konto nähme Umsätze aus dem Jahresarchiv (export-legacy-bank.ts).
  const nachReihenfolge = byId.size === 0;
  if (nachReihenfolge && accounts.length > 0) {
    const ids = [...new Set(rows.map((r) => r.accountId).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (ids.length === accounts.length)
      for (const [i, id] of ids.entries()) {
        byId.set(id, accounts[i]!);
      }
  }
  const counts = new Map<string, number>();
  const out: PapierkramBankTransaction[] = [];
  for (const row of rows) {
    if (!row.accountId || !row.date) continue;
    const base = externalIdOf(row);
    const number = (counts.get(base) ?? 0) + 1;
    counts.set(base, number);
    // Gleiche Zeilen in einer Datei bleiben einzeln; die zweite und jede weitere bekommt eine laufende Nummer (#3026)
    const externalId = number === 1 ? base : `${base}-${number}`;
    const account = byId.get(row.accountId);
    const counterIban = normalizeIban(row.counterpartyIban || undefined) ?? null;
    const accountIban = nachReihenfolge ? null : (normalizeIban(account?.iban || undefined) ?? null);
    out.push({
      externalId,
      accountId: row.accountId,
      accountName: text(account?.name) ?? (row.accountId ? `Konto ${row.accountId}` : null),
      accountIban,
      accountKind: accountKind(nachReihenfolge ? undefined : account),
      currency: (row.currency || "EUR").toUpperCase(),
      date: row.date,
      valueDate: row.valueDate,
      fee: null,
      amount: row.amount,
      status: row.status || "unknown",
      counterpartyName: text(row.counterpartyName),
      counterpartyIban: counterIban && isValidIban(counterIban) ? counterIban : null,
      purpose: text(row.purpose),
      transferId: null,
      raw: row.raw,
    });
  }
  return out.sort((a, b) => a.accountId.localeCompare(b.accountId) || a.date.localeCompare(b.date) || a.externalId.localeCompare(b.externalId));
}

export function bankAccountsInUse(transactions: PapierkramBankTransaction[]): number {
  return new Set(transactions.map((t) => t.accountId)).size;
}

export function bankGross(transactions: PapierkramBankTransaction[]): Cents {
  const total: Cents = transactions.reduce((sum, t) => sum + t.amount, 0);
  return total;
}
