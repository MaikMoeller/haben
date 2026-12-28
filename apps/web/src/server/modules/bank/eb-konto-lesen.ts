import {
  type EbBalance,
  type EbTransaction,
  EnableBankingApiError,
  type EnableBankingClient,
  enableBankingStatement,
  enableBankingVormerkungen,
  type ParsedStatement,
  StatementParseError,
  type Vormerkung,
} from "@haben/import";
import type { BankConnectionAccount } from "../../db/schema.ts";
import { fehlertext } from "../../fehlertext.ts";
import { sha256Of } from "../../storage.ts";
import { syncStart } from "./abruf-beginn.ts";
import { BankError } from "./bank-error.ts";
import type { StoreBatchInput } from "./import-batch.ts";
import { kontokennung } from "./kontokennung.ts";

/** Umsätze ab dem Beginn des Abrufs; lehnt die Bank den Zeitraum ab, ab dem späteren Tag, den `syncStart` dafür nennt */
async function umsaetzeHolen(api: EnableBankingClient, account: BankConnectionAccount, today: string) {
  const { from, fallback } = await syncStart(account, today);
  try {
    return { dateFrom: from, transactions: await api.transactions(account.uid, from, today) };
  } catch (error) {
    // Abgelehnt ist der Zeitraum nur bei 4xx; 401 und 403 (Zustimmung), 429 (zu viele Abrufe) und 5xx sind kein Urteil über
    // den Zeitraum: Der Abruf endet, und der nächste planmäßige Abruf versucht es wieder (runDueBankSyncs)
    const refused = error instanceof EnableBankingApiError && error.status >= 400 && error.status < 500 && ![401, 403, 429].includes(error.status);
    if (!refused) throw error;
    // Ohne Rückfall (Folgeabruf, etwa eines Kontos, das ein Konflikt anhält) nur dieses Konto anhalten
    if (!fallback) throw new BankError(`Abruf fehlgeschlagen: ${fehlertext(error)}`);
    // Manche Banken geben ohne frische Anmeldung nur 90 Tage heraus
    return { dateFrom: fallback, transactions: await api.transactions(account.uid, fallback, today) };
  }
}

/** Was die Bank für ein Konto liefert, gelesen und geprüft, aber noch nicht gespeichert */
export interface GelesenesKonto {
  /** Kennung für die Quellenbindung (#306); null, wenn die Bank keine nennt */
  identificationHash: string | null;
  transactions: EbTransaction[];
  balances: EbBalance[];
  statement: ParsedStatement;
  vorgemerkt: Vormerkung[];
  dateFrom: string;
  source: StoreBatchInput["source"];
}

async function holenUndLesen(api: EnableBankingClient, account: BankConnectionAccount, bank: string, today: string): Promise<GelesenesKonto> {
  const { dateFrom, transactions } = await umsaetzeHolen(api, account, today);
  const vorgemerkt = enableBankingVormerkungen(transactions);
  const balances = await api.balances(account.uid).catch(() => []);
  const statement = enableBankingStatement({
    account: { uid: account.uid, account_id: { iban: account.iban }, name: account.name },
    transactions,
    balances,
    dateFrom,
    dateTo: today,
  });
  return {
    // Ältere Verbindungen haben den identification_hash noch nicht gespeichert
    identificationHash: await kontokennung(account, () => api.accountDetails(account.uid)),
    transactions,
    balances,
    statement,
    vorgemerkt,
    dateFrom,
    source: { filename: `Abruf ${bank} ${today}`, sha256: sha256Of(Buffer.from(JSON.stringify(transactions), "utf8")) },
  };
}

/**
 * Holt und liest ein Konto über Enable Banking. `abgelehnt` nennt, warum Haben aus diesem Abruf für das Konto nichts übernimmt; jeder
 * andere Fehler betrifft die ganze Verbindung und beendet ihren Abruf.
 */
export async function kontoLesen(
  api: EnableBankingClient,
  account: BankConnectionAccount,
  bank: string,
  today: string,
): Promise<GelesenesKonto | { abgelehnt: string }> {
  try {
    return await holenUndLesen(api, account, bank, today);
  } catch (error) {
    if (error instanceof BankError || error instanceof StatementParseError) return { abgelehnt: error.message };
    throw error;
  }
}
