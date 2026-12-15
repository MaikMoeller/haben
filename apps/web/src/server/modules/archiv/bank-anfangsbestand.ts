import { lexToCents, sevNumber } from "@haben/import";
import { geldkonto, gewinnermittlungImJahr, type Cents } from "@haben/core";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { bankDuplicateConfirmedSql, echterImport } from "../../db/bank-open.ts";
import { db, schema } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { legacyTakeoverCutoff, TakeoverError } from "../auswertungen/index.ts";
import { activeOpenings } from "../buchhaltung/index.ts";
import { loadCompany } from "../stammdaten/index.ts";

/*
 * Anfangsbestand der Bankkonten aus sevDesk (#472): Je Bankkonto in Haben, das zu einem Zahlungskonto in sevDesk passt
 * (IBAN, bei PayPal das PayPal-Konto), vergleicht Haben den Stand in sevDesk am Stichtag der Übernahme mit dem Stand, mit
 * dem Haben das Konto führt. Den Stand in sevDesk rechnet Haben aus den archivierten Umsätzen (legacy_bank_transactions);
 * sevDesk selbst rechnet ihn ebenso (getBalanceAtDate ist die Summe der Umsätze, test-fixtures/sevdesk). Er ist nur so gut
 * wie die Umsätze, die sevDesk kennt: Unsicheres bestätigt oder legt eine Person fest. Keine Buchung.
 */

export class AnfangsbestandError extends UserError {}

export type AnfangsbestandErgebnis = "passt" | "abweichung" | "unsicher" | "bestaetigt" | "festgelegt";

export interface Anfangsbestand {
  bankAccountId: string;
  name: string;
  iban: string | null;
  /** Namen der passenden Zahlungskonten in sevDesk */
  sevdeskKonten: string[];
  /** Letzter Tag der alten Buchhaltung (Stichtag der Übernahme) */
  stichtag: string;
  /** Stand in sevDesk am Ende des Stichtags */
  sevdesk: Cents;
  /** Stand in Haben am Ende des Stichtags: Anfangssaldo des ersten Kontoauszugs plus Umsätze bis dahin; null ohne Anfangssaldo */
  haben: Cents | null;
  /** Haben minus sevDesk; null ohne Stand in Haben */
  differenz: Cents | null;
  /** sevDesk führt ein passendes Konto nicht in Euro: Bestätigen geht nicht, festlegen in Euro */
  fremdwaehrung: boolean;
  /** Warum der Stand aus sevDesk nicht sicher ist; leer = sicher */
  gruende: string[];
  entscheidung: { betrag: Cents; art: "confirmed" | "set"; am: string; notiz: string | null } | null;
  ergebnis: AnfangsbestandErgebnis;
}

const l = schema.legacyBankTransactions;
/** Nur Entscheidungen zum Stand aus sevDesk; einen Anfangsbestand von Hand (#2503, #2735) übergeht der Umzug */
const ausSevdesk = eq(schema.bankOpeningBalances.source, "sevdesk");
const b = schema.sevdeskCheckAccountBalances;

/** Stichtag der Übernahme; ein ungültig gewählter fällt wie bei den offenen Posten auf den aus den Daten zurück */
async function stichtag(requested?: string | null): Promise<string> {
  const cutoff = await legacyTakeoverCutoff(requested).catch((error: unknown) => {
    if (error instanceof TakeoverError) return legacyTakeoverCutoff();
    throw error;
  });
  return cutoff.date;
}

/** Zahlungskonten aus sevDesk mit Umsätzen im Archiv: Kennung, Name, IBAN, Art, Währung */
async function sevdeskKonten() {
  return db
    .selectDistinctOn([l.accountId], { id: l.accountId, name: l.accountName, iban: l.accountIban, kind: l.accountKind, currency: l.currency })
    .from(l)
    .where(eq(l.source, "sevdesk"))
    .orderBy(l.accountId, desc(l.createdAt));
}

/** Je Zahlungskonto der jüngste Stand aus sevDesk mit seinem Konto (raw) */
async function letzteStaende() {
  const rows = await db.selectDistinctOn([b.checkAccountId]).from(b).orderBy(b.checkAccountId, desc(b.createdAt));
  return new Map(rows.map((r) => [r.checkAccountId, r]));
}

async function summe(accountId: string, bis?: string): Promise<Cents> {
  const [row] = await db
    .select({ s: sql<string | null>`sum(${l.amount})` })
    .from(l)
    .where(and(eq(l.source, "sevdesk"), eq(l.accountId, accountId), bis ? sql`${l.date} <= ${bis}` : sql`true`));
  return Number(row?.s ?? 0);
}

/**
 * Stand in Haben am Ende von `tag`: erster echter Kontoauszug mit Anfangssaldo, plus Umsätze bis dahin ohne bestätigte
 * Dubletten. Nur wenn die Zeiträume der Auszüge lückenlos bis `tag` reichen; sonst fehlen Umsätze und der Stand ist unbekannt.
 */
async function habenStand(bankAccountId: string, tag: string): Promise<{ stand: Cents | null; grund: string | null }> {
  const i = schema.bankImports;
  const auszuege = await db
    .select({ von: i.periodFrom, bis: i.periodTo, anfang: i.openingBalance })
    .from(i)
    .where(and(eq(i.bankAccountId, bankAccountId), echterImport, sql`${i.periodFrom} is not null`))
    .orderBy(i.periodFrom, i.createdAt);
  const erster = auszuege[0];
  if (!erster?.von) return { stand: null, grund: "In Haben gibt es für das Konto noch keinen Kontoauszug oder Abruf mit Zeitraum." };
  if (erster.von > addDays(tag, 1)) return { stand: null, grund: `Haben führt das Konto erst ab ${formatDe(erster.von)}, nicht ab dem Tag nach dem Stichtag.` };
  if (erster.anfang === null) return { stand: null, grund: "Der erste Kontoauszug in Haben nennt keinen Anfangssaldo." };
  let bis = addDays(erster.von, -1);
  for (const a of auszuege) {
    if (bis >= tag) break;
    if (a.von! > addDays(bis, 1))
      return { stand: null, grund: `Den Kontoauszügen in Haben fehlt die Zeit vom ${formatDe(addDays(bis, 1))} bis ${formatDe(addDays(a.von!, -1))}.` };
    const ende = a.bis ?? a.von!;
    if (ende > bis) bis = ende;
  }
  if (bis < tag) return { stand: null, grund: `Die Kontoauszüge in Haben reichen nur bis ${formatDe(bis)}, nicht bis zum Stichtag.` };
  const t = schema.bankTransactions;
  const [row] = await db
    .select({ s: sql<string | null>`sum(${t.amount})` })
    .from(t)
    .where(
      and(eq(t.bankAccountId, bankAccountId), sql`${t.bookingDate} >= ${erster.von} and ${t.bookingDate} <= ${tag}`, sql`not ${bankDuplicateConfirmedSql}`),
    );
  return { stand: erster.anfang + Number(row?.s ?? 0), grund: null };
}

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function formatDe(day: string): string {
  return `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;
}

/** Anfangsbestand je passendem Bankkonto zum Stichtag der Übernahme (oder dem gewählten) */
export async function anfangsbestaende(requested?: string | null): Promise<Anfangsbestand[]> {
  const tag = await stichtag(requested);
  const [konten, staende, bank] = await Promise.all([
    sevdeskKonten(),
    letzteStaende(),
    db.select().from(schema.bankAccounts).where(isNull(schema.bankAccounts.excludedAt)).orderBy(schema.bankAccounts.name),
  ]);
  const result: Anfangsbestand[] = [];
  // PayPal hat keine IBAN: nur zuordnen, wenn es auf beiden Seiten genau ein PayPal-Konto gibt (wie export-legacy-bank.ts)
  const paypalEindeutig = konten.filter((k) => k.kind === "paypal").length === 1 && bank.filter((a) => a.provider === "paypal").length === 1;
  for (const account of bank) {
    const passend = konten.filter(
      (k) => (k.iban !== null && k.iban === account.iban) || (paypalEindeutig && k.kind === "paypal" && account.provider === "paypal"),
    );
    if (passend.length === 0) continue;
    const gruende: string[] = [];
    let sevdesk = 0;
    for (const k of passend) {
      sevdesk += await summe(k.id, tag);
      if (k.currency !== "EUR") gruende.push(`${k.name ?? "Konto"} führt sevDesk in ${k.currency}; leg den Stand am Stichtag in Euro fest.`);
      const stand = staende.get(k.id);
      if (!stand) {
        gruende.push(`Für ${k.name ?? "das Konto"} fehlt der Kontostand aus sevDesk; rufe noch einmal ab.`);
        continue;
      }
      // sevDesk rechnet den Stand aus seinen Umsätzen: fehlt dem Archiv einer, weicht die Summe ab
      if ((await summe(k.id, stand.day)) !== stand.balance) gruende.push(`Im Archiv fehlen Umsätze von ${k.name ?? "dem Konto"}; rufe noch einmal ab.`);
      // `balance` am Konto ist der Stand der Bank; weicht er ab, kennt sevDesk frühe Umsätze nicht
      const bankStand = stand.raw.balance;
      if (bankStand != null && bankStand !== "" && lexToCents(sevNumber(bankStand as string)) !== stand.balance)
        gruende.push(`sevDesk kennt nicht alle Umsätze von ${k.name ?? "dem Konto"}: Der Kontostand der Bank weicht von der Summe der Umsätze ab.`);
    }
    if (passend.length > 1) gruende.push(`In sevDesk passen ${passend.length} Konten dazu; der Stand ist ihre Summe.`);
    const haben = await habenStand(account.id, tag);
    if (haben.grund) gruende.push(haben.grund);
    const [entscheidung] = await db
      .select()
      .from(schema.bankOpeningBalances)
      .where(and(eq(schema.bankOpeningBalances.bankAccountId, account.id), eq(schema.bankOpeningBalances.cutoff, tag), ausSevdesk))
      .orderBy(desc(schema.bankOpeningBalances.createdAt))
      .limit(1);
    const differenz = haben.stand === null ? null : haben.stand - sevdesk;
    const ergebnis: AnfangsbestandErgebnis = entscheidung
      ? entscheidung.kind === "confirmed"
        ? "bestaetigt"
        : "festgelegt"
      : gruende.length > 0
        ? "unsicher"
        : differenz === 0
          ? "passt"
          : "abweichung";
    result.push({
      bankAccountId: account.id,
      name: account.name,
      iban: account.iban,
      sevdeskKonten: passend.map((k) => k.name ?? k.id),
      stichtag: tag,
      sevdesk: sevdesk,
      fremdwaehrung: passend.some((k) => k.currency !== "EUR"),
      haben: haben.stand,
      differenz,
      gruende,
      entscheidung: entscheidung
        ? { betrag: entscheidung.amount, art: entscheidung.kind, am: entscheidung.createdAt.toISOString(), notiz: entscheidung.note }
        : null,
      ergebnis,
    });
  }
  return result;
}

/** Für die Seite des Umzugs: Anfangsbestände und ob die Eröffnung sie vorschlägt (nur GmbH und UG) */
export async function openingBalanceOverview(requested?: string | null): Promise<{ openingBalances: Anfangsbestand[]; kapitalgesellschaft: boolean }> {
  const [openingBalances, company] = await Promise.all([anfangsbestaende(requested), loadCompany()]);
  const stichtag = (await legacyTakeoverCutoff(requested)).date;
  return { openingBalances, kapitalgesellschaft: gewinnermittlungImJahr(company, Number(addDays(stichtag, 1).slice(0, 4))) === "bilanz" };
}

/**
 * Eine Person bestätigt den Stand aus sevDesk oder legt einen eigenen fest, als Nachtrag. Bestätigen geht nur mit dem
 * Stand, den die Seite gezeigt hat; hat er sich seitdem geändert, lehnt Haben ab.
 */
export async function entscheideAnfangsbestand(
  actor: string,
  input: { bankAccountId: string; stichtag: string; art: "confirmed" | "set"; betrag: Cents; gesehen: Cents; notiz?: string | null },
): Promise<void> {
  const aktuell = (await anfangsbestaende(input.stichtag)).find((a) => a.bankAccountId === input.bankAccountId);
  if (!aktuell || aktuell.stichtag !== input.stichtag) throw new AnfangsbestandError("Zu diesem Konto und Stichtag gibt es keinen Stand aus sevDesk.");
  if (aktuell.sevdesk !== input.gesehen)
    throw new AnfangsbestandError("Der Stand aus sevDesk hat sich geändert. Lade die Seite neu und prüfe ihn noch einmal.");
  // Der Stand in fremder Währung käme sonst unverändert als Euro in die Eröffnung
  if (input.art === "confirmed" && aktuell.fremdwaehrung)
    throw new AnfangsbestandError("sevDesk führt das Konto nicht in Euro. Leg den Stand am Stichtag in Euro fest.");
  if (input.art === "confirmed" && input.betrag !== aktuell.sevdesk) throw new AnfangsbestandError("Bestätigen geht nur mit dem Stand aus sevDesk.");
  if (!Number.isSafeInteger(input.betrag)) throw new AnfangsbestandError("Der Betrag ist ungültig.");
  await withActor(actor, (tx) =>
    tx.insert(schema.bankOpeningBalances).values({
      bankAccountId: input.bankAccountId,
      cutoff: input.stichtag,
      amount: input.betrag,
      kind: input.art,
      suggested: aktuell.sevdesk,
      source: "sevdesk",
      note: input.notiz?.trim() || null,
      decidedBy: actor,
    }),
  );
}

export interface EroeffnungAusSevdesk {
  /** Tag der Eröffnung: der Tag nach dem Stichtag */
  datum: string;
  zeilen: { konto: string; bezeichnung: string; betrag: Cents }[];
  /** Konten ohne bestätigten Anfangsbestand: noch kein Vorschlag */
  offen: string[];
  /** Konten, deren Anfangsbestand zu einem anderen Stichtag bestätigt ist: Haben füllt sie nicht vor */
  anderesDatum: { name: string; bestaetigtZum: string }[];
}

/**
 * Vorschlag für die Eröffnungsbuchung bei GmbH und UG: je Bankkonto der bestätigte oder festgelegte Anfangsbestand
 * gegen 9000 Saldenvorträge, jedes Konto auf sein Geldkonto: Bank (SKR03 1200, SKR04 1800) oder eigenes Bank-Sachkonto
 * (#1853), Zahlungsdienstleister auf ihr Verrechnungskonto (#472). Nur was eine Person entschieden hat; ohne Entscheidung steht das Konto unter `offen`.
 * Gebucht wird über das Formular, erst wenn die Person bucht. Einzelunternehmen brauchen für die EÜR keine Eröffnung.
 */
export async function eroeffnungAusSevdesk(): Promise<EroeffnungAusSevdesk | null> {
  const company = await loadCompany();
  const bestaende = await anfangsbestaende();
  if (bestaende.length === 0) return null;
  const datum = addDays(bestaende[0]!.stichtag, 1);
  if (gewinnermittlungImJahr(company, Number(datum.slice(0, 4))) !== "bilanz") return null;
  // Steht zu dem Tag schon eine Eröffnung (von Hand oder aus dem DATEV-Stapel), stünde die Bank sonst doppelt darin
  if ((await activeOpenings()).some((o) => o.date === datum)) return null;
  const konten = new Map((await db.select().from(schema.bankAccounts)).map((a) => [a.id, a]));
  const zeilen = new Map<string, { konto: string; bezeichnung: string; betrag: Cents }>();
  const offen: string[] = [];
  const anderesDatum: { name: string; bestaetigtZum: string }[] = [];
  for (const a of bestaende) {
    const konto = konten.get(a.bankAccountId)!;
    // Das Geld auf einem privaten Konto gehört nicht der Gesellschaft (privatKontoPosting): kein Bankbestand der Eröffnung
    if (konto.purpose === "privat") continue;
    if (!a.entscheidung) {
      // Eine Entscheidung zu einem anderen Stichtag gilt nicht für diese Eröffnung: nennen, nicht vorfüllen
      const [andere] = await db
        .select({ cutoff: schema.bankOpeningBalances.cutoff })
        .from(schema.bankOpeningBalances)
        .where(and(eq(schema.bankOpeningBalances.bankAccountId, a.bankAccountId), ausSevdesk))
        .orderBy(desc(schema.bankOpeningBalances.createdAt))
        .limit(1);
      if (andere) anderesDatum.push({ name: a.name, bestaetigtZum: andere.cutoff });
      else offen.push(a.name);
      continue;
    }
    const nummer = geldkonto(company.kontenrahmen, konto);
    const vorher = zeilen.get(nummer);
    zeilen.set(nummer, {
      konto: nummer,
      bezeichnung: vorher ? `${vorher.bezeichnung}, ${a.name}` : a.name,
      betrag: (vorher?.betrag ?? 0) + a.entscheidung.betrag,
    });
  }
  return { datum, zeilen: [...zeilen.values()].filter((z) => z.betrag !== 0), offen, anderesDatum };
}
