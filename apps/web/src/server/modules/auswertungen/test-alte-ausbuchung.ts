import type { TaxShare } from "@haben/core";
import { actor, type Umgebung } from "./test-korrektur-ausbuchung.ts";
import { neuerSatz, type Angaben } from "./test-neuer-satz.ts";

/*
 * Skonto und Forderungsausfall, die Haben bis #3862 und #3906 nach einer Korrektur falsch auf die Steuersätze verteilt hat. Sie
 * ändern sich nicht von selbst; der Abgleich nennt sie, bis sie aufgehoben und neu gebucht sind oder eine spätere Ausbuchung
 * den Fehler ausgleicht. Bei Ist meldet ihn die Zahlung danach, dann nennt er die Zahlungen des Jahres.
 *
 * Rechnung über 1.000,00 € zu 19 % und 100,00 € zu 7 % netto (1.297,00 €), davon meist 595,00 € bezahlt.
 */

export const LEISTUNG = { serviceFrom: "2025-08-01", serviceTo: "2025-08-31" };
export const TEILZAHLUNG = 59_500;

export const ARTEN = (["SKR03", "SKR04"] as const).flatMap((kontenrahmen) =>
  (["ist", "soll"] as const).flatMap((versteuerung) =>
    [
      { leistungsdatum: "ohne Leistungsdatum", angaben: undefined },
      { leistungsdatum: "mit Leistungsdatum", angaben: LEISTUNG },
    ].map((fall) => ({ kontenrahmen, versteuerung, ...fall })),
  ),
);

/*
 * Anteile, wie sie main vor #3862 und #3906 (a51a6c118) gebucht hat. Die Korrektur nimmt 50,00 € zu 7 % zurück: 2 % Skonto samt
 * dem Unterschied der Teilzahlung zum Rest. Nimmt sie die 100,00 € ganz zurück: nur 19 %, ohne Zeile zu 7 %.
 */
export const MIT_UNTERSCHIED: TaxShare[] = [
  { rate: 1900, base: 3_974, tax: 756 },
  { rate: 700, base: -2_096, tax: -147 },
];
export const SKONTO = 2_487;
export const NUR_19: TaxShare[] = [{ rate: 1900, base: 2_000, tax: 380 }];

/** 11,90 €, denen der neue Satz der Korrektur `aufNull` fehlt */
export const OHNE_NEUEN_SATZ: TaxShare[] = [
  { rate: 1900, base: 1_000, tax: 190 },
  { rate: 700, base: 0, tax: 0 },
];

/** Was der Abgleich dazu nennt: erst die Ausbuchung, bei Ist nach der Restzahlung die Zahlungen des Jahres */
export const AUSBUCHUNG = [
  ["2025-10", "Ausbuchung 19", 3_974, 2_000],
  ["2025-10", "Ausbuchung 7", -2_096, 100],
];
export const ZAHLUNGEN = [
  ["2025-10", "Zahlung 19", 96_026, 98_000],
  ["2025-10", "Zahlung 7", 7_096, 4_900],
];

export function alteAusbuchungen(u: Umgebung) {
  const { beleg, zahle, genannt } = neuerSatz(u);

  /** Rechnung mit Teilzahlung, danach eine offene Korrektur, die `netto` zu 7 % zurücknimmt */
  async function rechnungMitTeilzahlung({ bezahlt = TEILZAHLUNG, angaben }: { bezahlt?: number; angaben?: Angaben } = {}) {
    const id = await beleg(
      [
        { netto: 100_000, satz: 1900 },
        { netto: 10_000, satz: 700 },
      ],
      "2025-09-01",
      undefined,
      angaben,
    );
    if (bezahlt) await zahle(id, bezahlt, "2025-09-05");
    return id;
  }
  async function mitOffenerKorrektur({ netto, ...rest }: { netto: number; bezahlt?: number; angaben?: Angaben }) {
    const id = await rechnungMitTeilzahlung(rest);
    return { id, korrekturId: await korrigiere(id, netto, rest.angaben) };
  }
  /** Korrektur, die 100,00 € von 19 % auf 0 % stellt (−19,00 €) */
  const aufNull = (id: string, datum: string) =>
    beleg(
      [
        { netto: -10_000, satz: 1900 },
        { netto: 10_000, satz: 0 },
      ],
      datum,
      id,
    );
  const korrigiere = (id: string, netto: number, angaben?: Angaben) => beleg([{ netto: -netto, satz: 700 }], "2025-09-10", id, angaben);

  const ausbuchen = (kind: "skonto" | "forderungsausfall", invoiceId: string, date: string, amount?: number) =>
    u.bank.writeOff(actor, { kind, invoiceId, date, amount });

  /** Stellt die Anteile einer Zahlung auf die einer älteren Version */
  const alteZahlung = (transactionId: string, anteile: TaxShare[]) =>
    u.sql.begin(async (tx) => {
      await tx`alter table allocations disable trigger user`;
      await tx`update allocations set tax_shares = ${JSON.stringify(anteile)}::text::jsonb where transaction_id = ${transactionId}`;
      await tx`alter table allocations enable trigger user`;
    });

  /** Hebt die `nr`-te noch geltende Ausbuchung auf */
  async function aufheben(invoiceId: string, date: string, nr = 0) {
    const rows = await u.sql<{ id: string }[]>`select id from write_offs w where invoice_id = ${invoiceId} and reverses_id is null
      and not exists (select 1 from write_offs r where r.reverses_id = w.id) order by created_at`;
    await u.bank.reverseWriteOff(actor, rows[nr]!.id, date);
  }

  /** Was der Abgleich nennt, als [Monat, Buchung und Satz, gebucht, richtig]; anderes als diese Prüfung darf es nicht sein */
  async function benannt(jahr = 2025) {
    return (await genannt(jahr)).map(({ zeitraum, posten, journal, quelle }) => {
      const treffer =
        /^Rechnung .+ \((Ausbuchung) nach der Korrektur\): Entgelt zu (\d+) %$|^Rechnung .+ \((Zahlung) nach der Ausbuchung\): Entgelt zu (\d+) %$/.exec(
          posten,
        );
      return [zeitraum, treffer ? `${treffer[1] ?? treffer[3]} ${treffer[2] ?? treffer[4]}` : posten, journal, quelle];
    });
  }

  async function hinweise(jahr = 2025): Promise<string[]> {
    const { abgleichJahr } = await import("./abgleich.ts");
    return (await abgleichJahr(jahr, "2026-12-31")).hinweise.filter((h) => h.includes("erst in einem späteren Jahr berichtigt"));
  }

  return { rechnungMitTeilzahlung, mitOffenerKorrektur, korrigiere, aufNull, ausbuchen, alteZahlung, aufheben, benannt, hinweise };
}
