// Vorschlag ohne Rechnung aus dem Zweck der Konten, bei Geldtransit mit der Gegenbuchung auf dem anderen Konto

import {
  amazonAusgleichMatcher,
  type DirectSuggestion,
  findPayoutGroup,
  gemeinsameReferenz,
  kartenausgleichGegenkonten,
  mitReferenzabgleich,
  type OwnAccount,
  payoutKey,
  providerMatcher,
  suggestDirectBooking,
} from "@haben/core";
import { anderswoVergeben, gegenbetraegePrivat, referenzGegenbuchungen, ueberReferenzVergeben } from "./geldtransit-referenz.ts";
import { payoutCandidates, transferCounterpart, type TransferCounterpart } from "./transfers.ts";

type Umsatz = Parameters<typeof suggestDirectBooking>[0] & Parameters<typeof anderswoVergeben>[0];
type Vorschlag = { direct: DirectSuggestion | null; counterpart: TransferCounterpart | null };

/** Dieselbe Referenz auf beiden Seiten geht vor Betrag und Datum (#1949) */
async function ueberReferenz(tx: Umsatz, account: OwnAccount, accounts: OwnAccount[]): Promise<Vorschlag | null> {
  const treffer = (await referenzGegenbuchungen([tx], accounts)).get(tx.id);
  if (!treffer) return null;
  const { gegenbuchung, referenz, konto } = treffer;
  return {
    direct: { kind: "geldtransit", reasons: [`Dieselbe Referenz wie der Umsatz auf dem Konto ${konto.name}: ${referenz}`], counterAccountId: konto.id },
    counterpart: {
      id: gegenbuchung.id,
      bookingDate: gegenbuchung.bookingDate,
      amount: gegenbuchung.amount,
      counterpartyName: gegenbuchung.counterpartyName,
      kontoName: konto.name,
      ueberReferenz: true,
      ...(!account.provider && tx.amount < 0 && { belegDort: true }),
      ...(konto.purpose === "privat" && { privat: true }),
    },
  };
}

/** Teil einer Auszahlung (Shopify): die Bank zeigt die Summe aller Teile mit derselben Auszahlungs-ID */
async function eingangZurTeilauszahlung(tx: Umsatz, key: string, account: OwnAccount, targets: string[]): Promise<TransferCounterpart | null> {
  const parts = (await payoutCandidates([account.id], tx.bookingDate)).filter((p) => payoutKey(p.bankReference) === key);
  const total = parts.reduce((s, p) => s + p.amount, 0);
  const bank = parts.every((p) => p.open === p.amount) ? await transferCounterpart({ ...tx, amount: total }, null, targets, providerMatcher(account)) : null;
  return bank ? { ...bank, payoutIds: parts.filter((p) => p.id !== tx.id).map((p) => p.id) } : null;
}

/** Eingang auf der Bank aus mehreren Teilen einer Auszahlung im Konto des Dienstleisters */
async function teileZumEingang(tx: Umsatz, konto: OwnAccount): Promise<TransferCounterpart | null> {
  const [first, ...rest] = findPayoutGroup(tx, await payoutCandidates([konto.id], tx.bookingDate)) ?? [];
  return first
    ? {
        id: first.id,
        bookingDate: first.bookingDate,
        amount: -tx.amount,
        counterpartyName: first.counterpartyName,
        kontoName: konto.name,
        payoutIds: rest.map((r) => r.id),
      }
    : null;
}

/** Gegenbuchung über Betrag und Datum */
async function gegenbuchung(tx: Umsatz, direct: DirectSuggestion, account: OwnAccount, accounts: OwnAccount[]): Promise<TransferCounterpart | null> {
  const { counterAccountId } = direct;
  // Auszahlung vom Dienstleister: Gegenbuchung auf einem Bankkonto, dort mit dem Namen des Dienstleisters. Ein Privatkonto bei
  // einem anderen (#2864) ist keins: Seine Umsätze nennen keine IBAN, jeder mit dem Gegenbetrag passte sonst
  const targets = counterAccountId ? [counterAccountId] : accounts.filter((a) => !a.provider).map((a) => a.id);
  const key = account.purpose === "zahlungsdienstleister" ? payoutKey(tx.bankReference) : null;
  if (key) return eingangZurTeilauszahlung(tx, key, account, targets);
  if (direct.kartenausgleich) {
    // Ohne Gegen-IBAN: die Gegenbuchung muss selbst nach Kartenausgleich aussehen (#521)
    const gegen = kartenausgleichGegenkonten(account, accounts);
    return transferCounterpart(tx, null, gegen.konten, gegen.passt, {
      strictProvider: true,
      vergeben: await ueberReferenzVergeben(-tx.amount, gegen.konten, accounts),
    });
  }
  const targetAccount = counterAccountId ? accounts.find((a) => a.id === counterAccountId) : undefined;
  const amazonPair = account.provider === "amazon" && targetAccount?.provider === "amazon";
  const matcher = amazonPair ? amazonAusgleichMatcher(account.marketplace) : providerMatcher(account);
  const vergeben = [account, targetAccount].some((a) => mitReferenzabgleich(a?.provider)) ? await anderswoVergeben(tx, account, accounts) : undefined;
  const counterpart = await transferCounterpart(tx, account.iban, targets, matcher, { strictProvider: amazonPair, vergeben });
  if (counterpart || !targetAccount || account.purpose === "zahlungsdienstleister") return counterpart;
  return teileZumEingang(tx, targetAccount);
}

/**
 * Das Bankkonto füllt oder leert ein Privatkonto bei einem Zahlungsdienstleister (#2864), etwa die Abbuchung für einen Einkauf
 * mit dem privaten PayPal-Konto: Entnahme oder Einlage, kein Geldtransit. Nur mit dem Gegenbetrag auf dem Privatkonto, denn auch
 * eine Zahlung über ein anderes PayPal-Konto nennt PayPal; ob er dort schon als privat gekennzeichnet ist, spielt keine Rolle.
 */
async function privatBeimDienstleister(tx: Umsatz, account: OwnAccount, accounts: OwnAccount[]): Promise<DirectSuggestion | null> {
  const konten = account.provider || account.purpose === "privat" ? [] : accounts.filter((a) => a.purpose === "privat" && a.provider);
  if (konten.length === 0) return null;
  const gegen = await gegenbetraegePrivat(tx, konten);
  const konto = konten.find((a) =>
    gegen.some((g) => g.bankAccountId === a.id && (providerMatcher(a)?.(tx) || gemeinsameReferenz({ ...tx, provider: null }, g))),
  );
  return konto ? { kind: "privat", reasons: [`Gegenbuchung auf deinem Privatkonto ${konto.name}`] } : null;
}

/** Vorschlag für einen ganz offenen Umsatz; ohne die nötige Gegenbuchung (Einkauf mit PayPal) keiner */
export async function geldtransitVorschlag(tx: Umsatz, account: OwnAccount, accounts: OwnAccount[]): Promise<Vorschlag> {
  const treffer = await ueberReferenz(tx, account, accounts);
  if (treffer) return treffer;
  const direct = suggestDirectBooking(tx, account, accounts);
  const counterpart = direct?.kind === "geldtransit" ? await gegenbuchung(tx, direct, account, accounts) : null;
  if (direct && (counterpart || !direct.requiresCounterpart)) return { direct, counterpart };
  return { direct: await privatBeimDienstleister(tx, account, accounts), counterpart: null };
}
