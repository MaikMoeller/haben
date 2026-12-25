import { ACCOUNTS } from "@haben/core";
import { actor, alteAusbuchung, umsatz, type Umgebung } from "./test-korrektur-ausbuchung.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

type Satz = 1900 | 700 | 0;
type Pos = { netto: number; satz: Satz; kost1Id?: string | null; kost2Id?: string | null };

const zeile = (p: Pos) => ({
  description: `Leistung ${p.satz}`,
  quantity: 1000,
  unit: "Psch." as const,
  unitPrice: p.netto,
  taxRate: p.satz,
  ...(p.kost1Id ? { kost1Id: p.kost1Id } : {}),
  ...(p.kost2Id ? { kost2Id: p.kost2Id } : {}),
});

/** Bausteine der Tests abgleich-altfall-*.review.test.ts (#3820): Belege, Zahlungen, Salden */
export function bausteine(u: Umgebung) {
  const rechnung = async (positionen: Pos[], art: { abschlag?: boolean; datum: string; leistung?: string | null }) => {
    const tag = art.abschlag ? null : art.leistung === undefined ? art.datum : art.leistung;
    const entwurf = await u.invoices.createDraft(actor, {
      ...(art.abschlag ? { variant: "abschlag" as const, advanceType: "anzahlung" as const } : {}),
      contactId: u.contactId,
      issueDate: art.datum,
      serviceFrom: tag,
      serviceTo: tag,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: positionen.map(zeile),
    });
    return (await u.invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand, { nullsatz: true })).id;
  };

  /** Korrektur, die `netto` von der Position zu `satz` zurücknimmt; liefert ihre ID */
  const korrigieren = async (invoiceId: string, satz: Satz, netto: number, datum: string) => {
    const korrektur = await u.invoices.createCorrection(actor, invoiceId, datum);
    const { draftInputOf } = await import("../rechnungen/index.ts");
    const geladen = (await u.invoices.getInvoice(korrektur.id))!;
    const eingabe = draftInputOf(geladen.invoice, geladen.lines);
    await u.invoices.updateDraft(actor, korrektur.id, { ...eingabe, lines: [{ ...eingabe.lines.find((z) => z.taxRate === satz)!, unitPrice: -netto }] });
    return (await u.invoices.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand, { nullsatz: true })).id;
  };

  const verrechnen = async (invoiceId: string, korrekturId: string, betrag: number, datum: string) => {
    const { settleInvoices } = await import("../rechnungen/index.ts");
    const { ids } = await settleInvoices(actor, { invoiceId, counterInvoiceId: korrekturId, amount: betrag, date: datum, note: "Verrechnung" });
    return ids[0]!;
  };

  /**
   * Ausbuchungen, wie Haben sie bis #3906 gebucht hat, solange eine Korrektur offen stand, die 7 % ganz zurücknimmt: nur 19 %,
   * ohne Zeile zu 7 %. Vor der Verrechnung liest der Anzahlungsplan sie deshalb über die volle Rechnung.
   */
  const ausbuchenNur19 = async (invoiceId: string, betrag: number, tage: readonly string[], kind: "skonto" | "forderungsausfall" = "skonto") => {
    const netto = (anzahl: number) => Math.round((anzahl * betrag) / 1.19);
    for (const [i, date] of tage.entries()) {
      const base = netto(i + 1) - netto(i);
      await alteAusbuchung(invoiceId, [{ rate: 1900, base, tax: betrag - base }], { kind, date });
    }
  };

  const zahlen = async (invoiceId: string, betrag: number, datum: string) => {
    const transactionId = await umsatz(u, betrag, datum);
    await u.bank.allocate(actor, { kind: "invoice", transactionId, invoiceId, amount: betrag });
    return (await u.sql`select id from allocations where transaction_id = ${transactionId}`)[0]!.id as string;
  };

  const zahlungAufheben = (id: string, datum: string) => u.bank.reverseAllocation(actor, id, datum);

  const abschliessen = (jahr: number) => u.sql`insert into year_closings (year) values (${jahr})`;

  /** Haben minus Soll je Rolle in den Kontenrahmen der Buchungen, von/bis einschließlich */
  const salden = async (von = "2000-01-01", bis = "2100-01-01") => {
    const rows = await u.sql`select e.kontenrahmen, l.account, sum(l.credit - l.debit)::int as saldo from journal_lines l
      join journal_entries e on e.id = l.entry_id where e.date >= ${von} and e.date <= ${bis} group by 1, 2`;
    const saldo = (konto: (a: (typeof ACCOUNTS)["SKR03" | "SKR04"]) => string) =>
      rows.reduce((s, r) => (r.account === konto(ACCOUNTS[r.kontenrahmen as "SKR03" | "SKR04"]) ? s + Number(r.saldo) : s), 0);
    return {
      ust19: saldo((a) => a.ust[1900]),
      ust7: saldo((a) => a.ust[700]),
      nichtFaellig19: saldo((a) => a.ustNichtFaellig[1900]),
      nichtFaellig7: saldo((a) => a.ustNichtFaellig[700]),
      anzahlungen: saldo((a) => a.erhalteneAnzahlungen),
      forderungen: saldo((a) => a.forderungen),
    };
  };

  /** Journal als Text, je Buchungszeile eine Zeile */
  const journal = async () => {
    const rows =
      await u.sql`select e.id, e.date::text as datum, e.description as text, l.account, l.debit::int as soll, l.credit::int as haben, l.basis::int as basis, l.kost1, l.kost2
      from journal_entries e join journal_lines l on l.entry_id = e.id order by e.created_at, e.id, l.id`;
    return rows.map(
      (r) =>
        `${r.datum} ${r.text} | ${r.account} S${r.soll} H${r.haben}${r.basis === null ? "" : ` B${r.basis}`}${r.kost1 ? ` K1=${r.kost1}` : ""}${r.kost2 ? ` K2=${r.kost2}` : ""}`,
    );
  };

  return { rechnung, korrigieren, verrechnen, ausbuchenNur19, zahlen, zahlungAufheben, abschliessen, salden, journal };
}
