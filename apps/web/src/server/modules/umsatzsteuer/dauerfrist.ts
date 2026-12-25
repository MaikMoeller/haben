import {
  ACCOUNTS,
  dauerfristActive,
  dauerfristFrequency,
  fehlendeVoranmeldungen,
  filingPeriodsOfYear,
  monateMitTaetigkeit,
  sondervorauszahlung,
  sondervorauszahlungFor,
  sondervorauszahlungTermin,
  toElsterSteuernummer,
  type Bundesland,
  type Cents,
  type DauerfristSetting,
  type VatFrequency,
  type VatFrequencySetting,
  type VatPeriod,
  kalenderjahrZeitraum,
} from "@haben/core";
import { buildDauerfristXml, type ElsterClient, type ElsterResult } from "@haben/elster";
import { and, desc, eq, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { beginnDerBuecher } from "../buchhaltung/index.ts";
import { type Abgabeart, PRODUKT_VERSION, protokollSpalten, SPERRE, uebermitteln, underSendLock, type ElsterVorgang } from "../elster/index.ts";
import { companyIssueSentences, kleinunternehmerHistory, lastDayOfMonth, loadCompany } from "../stammdaten/index.ts";
import { VatError } from "./vat.ts";
import { abgegebeneZeitraeume, loadFrequencies } from "./zeitraum.ts";
import { dauerfristEuerHinweis } from "./dauerfrist-euer-hinweis.ts";

/*
 * Dauerfristverlängerung (§ 46–48 UStDV): Antrag bzw. Anmeldung der Sondervorauszahlung über ELSTER (USt 1 H), der Stand
 * je Jahr und die Sondervorauszahlung, die in der letzten Voranmeldung des Jahres abgezogen wird (Kz 39).
 */

export async function loadDauerfrist(q: Db | Tx = db): Promise<DauerfristSetting[]> {
  return q
    .select({ year: schema.vatExtensions.year, active: schema.vatExtensions.active, sondervorauszahlung: schema.vatExtensions.sondervorauszahlung })
    .from(schema.vatExtensions)
    .orderBy(schema.vatExtensions.year);
}

/** Besteht die Dauerfristverlängerung im Jahr des Zeitraums? Dann ist die Voranmeldung einen Monat später fällig */
export async function dauerfristFor(year: number, q: Db | Tx = db): Promise<boolean> {
  return dauerfristActive(await loadDauerfrist(q), year);
}

export interface DauerfristInput {
  year: number;
  active: boolean;
  /** Außerhalb von Haben angemeldete Sondervorauszahlung in Cent (volle Euro); null ohne */
  sondervorauszahlung: Cents | null;
}

/**
 * Ist die Sondervorauszahlung des Jahres echt angemeldet (Übermittlung aus Haben) oder gezahlt (Buchung auf dem Konto
 * „Umsatzsteuer-Vorauszahlungen 1/11“)? Ein nur von Hand eingetragener Stand lässt sich dagegen zurücknehmen.
 */
async function sondervorauszahlungFiled(tx: Tx, year: number): Promise<boolean> {
  const [row] = await tx.execute<{ filed: boolean }>(sql`
    select exists (
      select 1 from vat_extension_submissions s
      where s.year = ${year} and s.kind = 'send' and s.ok and coalesce(s.kz38, 0) > 0
    ) or exists (
      select 1 from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.date >= ${kalenderjahrZeitraum(year).von} and e.date <= ${kalenderjahrZeitraum(year).bis}
        and l.account = case e.kontenrahmen when 'SKR03' then ${ACCOUNTS.SKR03.sondervorauszahlung} else ${ACCOUNTS.SKR04.sondervorauszahlung} end
    ) as filed`);
  return Boolean(row?.filed);
}

/**
 * Stand von Hand: beantragt außerhalb von Haben, oder beendet (zurückgenommen oder vom Finanzamt widerrufen). Unter der
 * Sendesperre des Antrags, damit die Klärung einer unklaren Übermittlung ihn nicht überschreibt.
 */
export async function saveDauerfrist(actor: string, input: DauerfristInput): Promise<{ euerHinweis: string | null }> {
  if (input.sondervorauszahlung !== null && (input.sondervorauszahlung < 0 || input.sondervorauszahlung % 100 !== 0)) {
    throw new VatError("Die Sondervorauszahlung ist ein Betrag in vollen Euro, nicht negativ.");
  }
  const values = { active: input.active, sondervorauszahlung: input.active ? input.sondervorauszahlung : null, updatedAt: new Date() };
  const speichern = async (tx: Tx) => {
    // Die Sondervorauszahlung wird in der letzten Voranmeldung angerechnet, für die die Verlängerung gilt (§ 48 Abs. 4
    // UStDV). Ein Ende im Lauf des Jahres bildet Haben nicht ab; beendet würde sie aus Kz 39 und dem Vorauszahlungssoll fallen.
    const [own] = await tx.select().from(schema.vatExtensions).where(eq(schema.vatExtensions.year, input.year)).for("update");
    if (!input.active && own?.active && (own.sondervorauszahlung ?? 0) > 0 && (await sondervorauszahlungFiled(tx, input.year))) {
      throw new VatError(
        `Für ${input.year} ist eine Sondervorauszahlung angemeldet; die Verlängerung lässt sich erst ab dem Folgejahr beenden. Endet sie im Lauf des Jahres, rechnet das Finanzamt die Sondervorauszahlung in der letzten Voranmeldung davor an.`,
      );
    }
    const euerHinweis = await dauerfristEuerHinweis(tx, await loadDauerfrist(tx), { year: input.year, ...values });
    await tx
      .insert(schema.vatExtensions)
      .values({ year: input.year, ...values })
      .onConflictDoUpdate({ target: schema.vatExtensions.year, set: values });
    return { euerHinweis };
  };
  return underSendLock(SPERRE.dauerfrist(input.year), "send", () => withActor(actor, speichern));
}

/** Letzter Voranmeldungszeitraum des Jahres: in ihm wird die Sondervorauszahlung abgezogen (§ 48 Abs. 4 UStDV) */
export function isLastPeriodOfYear(settings: readonly VatFrequencySetting[], period: VatPeriod): boolean {
  const last = filingPeriodsOfYear(settings, period.year).at(-1);
  return last?.month === period.month;
}

/** Kz 39 für einen Zeitraum: die für das Jahr angemeldete Sondervorauszahlung, nur im letzten Zeitraum des Jahres */
export async function kz39For(period: VatPeriod, q: Db | Tx = db): Promise<Cents> {
  const [frequencies, settings] = await Promise.all([loadFrequencies(q), loadDauerfrist(q)]);
  return isLastPeriodOfYear(frequencies, period) ? sondervorauszahlungFor(settings, period.year) : 0;
}

/** Summe der Vorauszahlungen eines Jahres: je Zeitraum die zuletzt gesendete Voranmeldung, mit dem Abzug in Kz 39 */
async function vorauszahlungen(year: number): Promise<{ kz83: Cents; kz39: Cents; gesendet: VatPeriod[]; mitBetrag: VatPeriod[] }> {
  const sent = await db
    .select({ month: schema.vatReturns.month, kz83: schema.vatReturns.kz83, kz39: schema.vatReturns.kz39 })
    .from(schema.vatReturns)
    .where(and(eq(schema.vatReturns.year, year), eq(schema.vatReturns.status, "sent")))
    .orderBy(desc(schema.vatReturns.sentAt));
  const latest = new Map<number, { kz83: Cents; kz39: Cents }>();
  for (const row of sent) if (!latest.has(row.month)) latest.set(row.month, row);
  const values = [...latest.values()];
  return {
    kz83: values.reduce((s, v) => s + v.kz83, 0),
    kz39: values.reduce((s, v) => s + v.kz39, 0),
    gesendet: [...latest.keys()].map((month) => ({ year, month })),
    mitBetrag: [...latest].filter(([, v]) => v.kz83 !== 0 || v.kz39 !== 0).map(([month]) => ({ year, month })),
  };
}

export interface SondervorauszahlungVorschlag {
  /** null, wenn Voranmeldungen fehlen und keine einzige da ist: 0 € wäre dann kein Vorschlag, sondern eine Lücke */
  betrag: Cents | null;
  vorauszahlungen: Cents;
  angerechnet: Cents;
  months: number;
  /** Gesendete Voranmeldungen des Vorjahres */
  periods: number;
  /** Zeiträume des Vorjahres ab dem Beginn der Tätigkeit ohne Voranmeldung in Haben; dann ist die Summe unvollständig */
  fehlend: VatPeriod[];
}

/**
 * Vorschlag nach § 47 UStDV aus den gesendeten Voranmeldungen des Vorjahres; null ohne Tätigkeit im Vorjahr. Die Monate
 * zählen ab dem Beginn der Tätigkeit (`monateMitTaetigkeit`), die fehlenden Voranmeldungen nach den Zeiträumen des Vorjahres.
 */
export async function sondervorauszahlungVorschlag(
  year: number,
  frequencies: readonly VatFrequencySetting[],
  foundedOn: string | null,
): Promise<SondervorauszahlungVorschlag | null> {
  const [beginn, alle, vorjahr] = await Promise.all([beginnDerBuecher(), abgegebeneZeitraeume(), vorauszahlungen(year - 1)]);
  const { kz83, kz39, gesendet, mitBetrag } = vorjahr;
  // Das Gründungsdatum ist die Angabe des Nutzers zur Aufnahme der Tätigkeit: Eine Nullmeldung davor widerlegt sie nicht, nur
  // eine Vorauszahlung, die in der Summe steckt. Ohne Gründungsdatum zählt jede Voranmeldung (Review Runde 2 #3879)
  const abgegeben = foundedOn === null ? alle : mitBetrag;
  const months = monateMitTaetigkeit(year, { foundedOn, ersteBuchung: beginn.date, eroeffnung: beginn.eroeffnung, abgegeben });
  if (months === null) return null;
  const kleinunternehmerAm = await kleinunternehmerHistory();
  const fehlend = fehlendeVoranmeldungen(frequencies, year, months, gesendet, (m) => kleinunternehmerAm(lastDayOfMonth(m.year, m.month)));
  return {
    betrag: gesendet.length === 0 && fehlend.length > 0 ? null : sondervorauszahlung({ vorauszahlungen: kz83, angerechnet: kz39, months }),
    vorauszahlungen: kz83,
    angerechnet: kz39,
    months,
    periods: gesendet.length,
    fehlend,
  };
}

export async function dauerfristSubmissions(year: number) {
  return db
    .select({
      id: schema.vatExtensionSubmissions.id,
      kind: schema.vatExtensionSubmissions.kind,
      kz38: schema.vatExtensionSubmissions.kz38,
      berichtigt: schema.vatExtensionSubmissions.berichtigt,
      ok: schema.vatExtensionSubmissions.ok,
      code: schema.vatExtensionSubmissions.code,
      message: schema.vatExtensionSubmissions.message,
      transferTicket: schema.vatExtensionSubmissions.transferTicket,
      hasPdf: schema.vatExtensionSubmissions.protocolPdf,
      createdAt: schema.vatExtensionSubmissions.createdAt,
    })
    .from(schema.vatExtensionSubmissions)
    .where(eq(schema.vatExtensionSubmissions.year, year))
    .orderBy(desc(schema.vatExtensionSubmissions.createdAt))
    .then((rows) => rows.map(({ hasPdf, ...row }) => ({ ...row, hasPdf: hasPdf !== null })));
}

export interface DauerfristOverview {
  year: number;
  /** Abgabeart des Jahres (`dauerfristFrequency`): monatlich mit Sondervorauszahlung, vierteljährlich ohne, befreit gar nicht */
  frequency: VatFrequency;
  /** Termin der Sondervorauszahlung, zur ersten monatlichen Voranmeldung ab dem Gründungsdatum; null ohne monatlichen Zeitraum */
  termin: ReturnType<typeof sondervorauszahlungTermin>;
  active: boolean;
  /** Eigener Eintrag für das Jahr (Antrag gesendet oder von Hand) */
  own: DauerfristSetting | null;
  /** Echt übermittelt in Haben */
  sent: boolean;
  vorschlag: SondervorauszahlungVorschlag | null;
  submissions: Awaited<ReturnType<typeof dauerfristSubmissions>>;
}

/** `firma`: Bundesland für den Werktag, Gründungsdatum für den Termin und den Vorschlag der Sondervorauszahlung */
export async function dauerfristOverview(
  year: number,
  frequencies: VatFrequencySetting[],
  firma: { bundesland: Bundesland | null; foundedOn: string | null },
): Promise<DauerfristOverview> {
  const [settings, submissions, vorschlag] = await Promise.all([
    loadDauerfrist(),
    dauerfristSubmissions(year),
    sondervorauszahlungVorschlag(year, frequencies, firma.foundedOn),
  ]);
  return {
    year,
    frequency: dauerfristFrequency(frequencies, year, firma.foundedOn),
    termin: sondervorauszahlungTermin(frequencies, year, firma.bundesland, firma.foundedOn),
    active: dauerfristActive(settings, year),
    own: settings.find((s) => s.year === year) ?? null,
    sent: submissions.some((s) => s.kind === "send" && s.ok),
    vorschlag,
    submissions,
  };
}

export interface DauerfristSubmitOptions {
  kind: ElsterVorgang;
  year: number;
  /** Bei monatlicher Abgabe Pflicht (volle Euro), bei vierteljährlicher leer */
  sondervorauszahlung: Cents | null;
  berichtigt: boolean;
  pin?: string;
  herstellerId?: string;
}

/** Prüft die Angaben gegen die Abgabeart des Jahres (`dauerfristFrequency`); die Meldung ist für den Nutzer */
function antragProblem(frequency: VatFrequency, options: DauerfristSubmitOptions, sentBefore: boolean): string | null {
  if (frequency === "keine") return `Für ${options.year} ist keine Voranmeldung eingestellt; eine Dauerfristverlängerung braucht es dann nicht.`;
  if (frequency === "monatlich" && options.sondervorauszahlung === null) {
    return "Bei monatlicher Abgabe gehört zum Antrag die Sondervorauszahlung (§ 47 UStDV), notfalls 0 €.";
  }
  if (frequency === "vierteljaehrlich" && options.sondervorauszahlung !== null) {
    return "Bei vierteljährlicher Abgabe gibt es keine Sondervorauszahlung; der Antrag geht ohne Betrag.";
  }
  if (options.sondervorauszahlung !== null && (options.sondervorauszahlung < 0 || options.sondervorauszahlung % 100 !== 0)) {
    return "Die Sondervorauszahlung ist ein Betrag in vollen Euro, nicht negativ.";
  }
  if (options.berichtigt && !sentBefore) return "Berichtigen lässt sich nur eine schon gesendete Anmeldung der Sondervorauszahlung.";
  if (!options.berichtigt && sentBefore && options.kind === "send") {
    return `Für ${options.year} ist schon übermittelt. Eine geänderte Sondervorauszahlung sendest du als berichtigte Anmeldung.`;
  }
  return null;
}

type GesendeterAntrag = Pick<DauerfristSubmitOptions, "year" | "sondervorauszahlung" | "berichtigt">;

/** Der Hinweis nennt die Folge für die EÜR, wenn sich mit der Verlängerung eine Fälligkeit verschiebt */
export const dauerfristAbgabe: Abgabeart<GesendeterAntrag, "dauerfrist"> = {
  art: "dauerfrist",
  titel: ({ year, sondervorauszahlung }) =>
    sondervorauszahlung === null ? `Dauerfristverlängerung ${year}` : `Dauerfristverlängerung ${year} mit Sondervorauszahlung`,
  protokollieren: async (tx, versuch) => {
    const { year, sondervorauszahlung, berichtigt } = versuch.daten;
    await tx.insert(schema.vatExtensionSubmissions).values({ year, kz38: sondervorauszahlung, berichtigt, ...protokollSpalten(versuch) });
    if (!versuch.result.ok || versuch.vorgang !== "send") return null;
    const values = { active: true, sondervorauszahlung, updatedAt: new Date() };
    const hinweis = await dauerfristEuerHinweis(tx, await loadDauerfrist(tx), { year, ...values });
    await tx
      .insert(schema.vatExtensions)
      .values({ year, ...values })
      .onConflictDoUpdate({ target: schema.vatExtensions.year, set: values });
    return hinweis;
  },
};

/**
 * Prüft oder übermittelt den Antrag auf Dauerfristverlängerung bzw. die Anmeldung der Sondervorauszahlung. Jeder Versuch
 * landet in vat_extension_submissions; eine erfolgreiche Echtübermittlung trägt die Verlängerung für das Jahr ein.
 */
export async function submitDauerfrist(
  actor: string,
  client: ElsterClient,
  options: DauerfristSubmitOptions,
): Promise<ElsterResult & { euerHinweis: string | null }> {
  const { hinweis, ...result } = await uebermitteln(client, {
    actor,
    sperre: SPERRE.dauerfrist(options.year),
    vorgang: options.kind,
    herstellerId: options.herstellerId,
    pin: options.pin,
    vorbereiten: async ({ test, herstellerId }) => {
      const [frequencies, submissions, company] = await Promise.all([loadFrequencies(), dauerfristSubmissions(options.year), loadCompany()]);
      const problem = antragProblem(
        dauerfristFrequency(frequencies, options.year, company.foundedOn),
        options,
        submissions.some((s) => s.kind === "send" && s.ok),
      );
      if (problem) throw new VatError(problem);
      const issues = companyIssueSentences(company);
      if (issues.length > 0) throw new VatError(issues.join(" "));
      const xml = buildDauerfristXml({
        year: options.year,
        steuernummer13: toElsterSteuernummer(company.steuernummer, company.bundesland!),
        sondervorauszahlung: options.sondervorauszahlung,
        berichtigt: options.berichtigt,
        datenlieferant: { name: company.name, strasse: company.strasse, plz: company.plz, ort: company.ort },
        herstellerId,
        produktVersion: PRODUKT_VERSION,
        test,
      });
      return { xml, daten: { year: options.year, sondervorauszahlung: options.sondervorauszahlung, berichtigt: options.berichtigt } };
    },
    abgabe: dauerfristAbgabe,
  });
  return { ...result, euerHinweis: hinweis };
}

export async function loadDauerfristProtocol(id: string) {
  const [row] = await db
    .select({ pdf: schema.vatExtensionSubmissions.protocolPdf, year: schema.vatExtensionSubmissions.year, kz38: schema.vatExtensionSubmissions.kz38 })
    .from(schema.vatExtensionSubmissions)
    .where(eq(schema.vatExtensionSubmissions.id, id));
  if (!row?.pdf) return null;
  return { pdf: row.pdf, filename: `${row.kz38 === null ? "Dauerfristverlaengerung" : "Sondervorauszahlung"}-${row.year}-Protokoll.pdf` };
}
