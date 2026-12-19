import {
  abschluss,
  carryForward,
  einzelunternehmerVortrag,
  isEinzelunternehmen,
  type Rechtsform,
  gewinnermittlungImJahr,
  isKapitalgesellschaft,
  kapgSteuern,
  type Abschluss,
  type KapgSteuern,
  type Kontenrahmen,
  type WirtschaftsjahrEinstellung,
  wirtschaftsjahrZu,
} from "@haben/core";
import { datevSachkontenSalden, datevSalden, datevSteuerHinweise, hasOpeningBalances, type DatevSaldenBooking } from "@haben/import";
import { eq, lte, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { refreshOwnAccountNames } from "../eigene-konten/index.ts";
import { accountName } from "../buchhaltung/index.ts";
import { abschlussHinweise, type AbschlussHinweis } from "../jahresabschluss/index.ts";
import { gespeicherteKapgAngaben } from "../koerperschaft/index.ts";
import { formatDate } from "../../../lib/format.ts";
import { loadCompany, wirtschaftsjahrDerFirma, wirtschaftsjahrEinstellung } from "../stammdaten/index.ts";

/*
 * Jahresabschluss aus dem DATEV-Buchungsstapel im Archiv, nur GmbH und UG: Bilanz, GuV, Körperschaft- und Gewerbesteuer
 * eines Jahres aus der alten Buchhaltung, gerechnet mit denselben Funktionen wie aus dem Journal. Zum Vergleich mit dem
 * Abschluss der Steuerberatung; gebucht wird nichts.
 */

/** Woher die Bestände zum Jahresbeginn kommen */
export type DatevVortrag = "stapel" | "vorjahre" | "keiner";

export interface DatevAbschluss {
  year: number;
  kontenrahmen: Kontenrahmen;
  vortrag: DatevVortrag;
  report: Abschluss;
  /** Salden zum 31.12. je Sachkonto samt Vortrag (Soll − Haben); daraus die Eröffnung des Folgejahres */
  salden: { account: string; saldo: number }[];
  names: Record<string, string>;
  steuern: KapgSteuern | null;
  issues: AbschlussHinweis[];
}

type Row = DatevSaldenBooking & { date: string; kontenrahmen: string | null; filename: string | null };

async function bookingsUntil(bis: string): Promise<Row[]> {
  const b = schema.datevBookings;
  const f = schema.archiveFiles;
  return db
    .select({
      date: b.date,
      amount: b.amount,
      side: b.side,
      account: b.account,
      contraAccount: b.contraAccount,
      buKey: b.buKey,
      accountLength: sql<number | null>`(${f.meta} -> 'header' ->> 'accountLength')::int`,
      kontenrahmen: sql<string | null>`${f.meta} -> 'header' ->> 'kontenrahmen'`,
      filename: f.filename,
    })
    .from(b)
    .leftJoin(f, eq(f.id, b.fileId))
    .where(lte(b.date, bis));
}

/**
 * Eröffnung aus dem Stapel selbst (9000 bis 9009) oder aus den Stapeln der Vorjahre wie beim Saldenvortrag im Journal: die
 * Sachkonten vorgetragen, die Personenkonten saldiert datevSalden mit den Buchungen der Vorjahre (`vorjahre`).
 */
function openingFor(
  kontenrahmen: Kontenrahmen,
  inYear: Row[],
  prior: Row[],
  rechtsform: Rechtsform,
  einstellung: WirtschaftsjahrEinstellung,
): { vortrag: DatevVortrag; balances: Map<string, number>; vorjahre: Row[] } {
  if (hasOpeningBalances(inYear)) return { vortrag: "stapel", balances: new Map(), vorjahre: [] };
  if (prior.length === 0) return { vortrag: "keiner", balances: new Map(), vorjahre: [] };
  const vorjahre = sinceLastOpening(prior, einstellung);
  return {
    vortrag: "vorjahre",
    balances: (isEinzelunternehmen(rechtsform) ? einzelunternehmerVortrag : carryForward)(kontenrahmen, datevSachkontenSalden(vorjahre, kontenrahmen)),
    vorjahre,
  };
}

/**
 * Buchungen der Vorjahre ab dem letzten Wirtschaftsjahr, dessen Stapel seine Eröffnungsbilanz mitbringt; die früheren
 * stecken darin schon
 */
function sinceLastOpening(prior: Row[], einstellung: WirtschaftsjahrEinstellung): Row[] {
  const beginn = (r: Row) => wirtschaftsjahrZu(r.date, einstellung).von;
  const starts = [...new Set(prior.map(beginn))].sort().reverse();
  const opening = starts.find((von) => hasOpeningBalances(prior.filter((r) => beginn(r) === von)));
  return opening ? prior.filter((r) => r.date >= opening) : prior;
}

function merge(jahr: { account: string; saldo: number }[], vortrag: Map<string, number>) {
  const salden = new Map(vortrag);
  for (const { account, saldo } of jahr) salden.set(account, (salden.get(account) ?? 0) + saldo);
  return [...salden].map(([account, saldo]) => ({ account, saldo })).sort((a, b) => a.account.localeCompare(b.account, "de", { numeric: true }));
}

function hinweise(
  kontenrahmen: Kontenrahmen,
  year: number,
  beginn: string,
  inYear: Row[],
  vortrag: DatevVortrag,
  mitSteuern: boolean,
  kapitalgesellschaft: boolean,
): AbschlussHinweis[] {
  const fremd = [...new Set(inYear.filter((r) => r.kontenrahmen && r.kontenrahmen !== kontenrahmen).map((r) => `${r.filename} (${r.kontenrahmen})`))];
  return [
    ...fremd.map((datei) => ({
      tone: "fehler" as const,
      text: `${datei} ist in einem anderen Kontenrahmen als die Firmendaten (${kontenrahmen}); die Posten stimmen dann nicht.`,
    })),
    ...(vortrag === "keiner"
      ? [
          {
            tone: "hinweis" as const,
            text: `Der Stapel enthält keine Eröffnungsbuchungen (9000 bis 9009) und es gibt keinen Stapel aus den Vorjahren: Die Bestände zum ${formatDate(beginn)} fehlen, die Bilanz ist unvollständig. GuV und Steuern betrifft das nicht.`,
          },
        ]
      : []),
    ...(mitSteuern || !kapitalgesellschaft
      ? []
      : [
          {
            tone: "hinweis" as const,
            text: `Für Körperschaft- und Gewerbesteuer fehlen Hebesatz und Verlustvorträge ${year}; sie stehen unter Jahresabschluss ${year}.`,
          },
        ]),
  ];
}

/** Abschluss eines Jahres aus den archivierten DATEV-Buchungen; null ohne Buchungen im Jahr oder im Einzelunternehmen */
export async function datevAbschluss(year: number): Promise<DatevAbschluss | null> {
  await refreshOwnAccountNames();
  const company = await loadCompany();
  if (gewinnermittlungImJahr(company, year) !== "bilanz") return null;
  const wj = wirtschaftsjahrDerFirma(company, year);
  const rows = await bookingsUntil(wj.bis);
  const start = wj.von;
  const inYear = rows.filter((r) => r.date >= start);
  if (inYear.length === 0) return null;
  const kontenrahmen = company.kontenrahmen;
  const opening = openingFor(
    kontenrahmen,
    inYear,
    rows.filter((r) => r.date < start),
    company.rechtsform,
    wirtschaftsjahrEinstellung(company),
  );
  const salden = merge(datevSalden(inYear, kontenrahmen, opening.vorjahre), opening.balances);
  const report = abschluss(kontenrahmen, salden);
  const angaben = isKapitalgesellschaft(company.rechtsform) ? await gespeicherteKapgAngaben(year) : null;
  const steuern = angaben ? kapgSteuern(kontenrahmen, year, salden, report.jahresergebnis, angaben) : null;
  return {
    year,
    kontenrahmen,
    vortrag: opening.vortrag,
    report,
    salden,
    names: Object.fromEntries(salden.map((s) => [s.account, accountName(kontenrahmen, s.account)])),
    steuern,
    issues: [
      ...hinweise(kontenrahmen, year, start, inYear, opening.vortrag, steuern !== null, isKapitalgesellschaft(company.rechtsform)),
      ...datevSteuerHinweise(inYear, kontenrahmen).map((text) => ({ tone: "hinweis" as const, text })),
      ...abschlussHinweise(report, kontenrahmen, "hinweis"),
    ],
  };
}
