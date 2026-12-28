import { isEwrIban, isValidIban, LOHN_KONTEN, monatsname, type Cents } from "@haben/core";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../../db/index.ts";
import { lohnAuszahlungen, lohnverbindlichkeitSaldo, spaetereLohnAuszahlungen, type LohnAuszahlung } from "../lohn/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { BankError } from "./bank-error.ts";
import { auftraggeber, newId, schreibeUeberweisungsdatei } from "./sepa-transfers.ts";

/*
 * SEPA-Datei aus festgeschriebenen Lohnabrechnungen (#2889), auf der pain.001-Datei der Belege. Haben bucht dabei nichts:
 * Bezahlt wird über den Bankabgleich („Lohn/Gehalt an Mitarbeiter“).
 */

export interface LohnZahlung extends LohnAuszahlung {
  /** Warum die Abrechnung nicht in die Datei kann: IBAN fehlt oder ist ungültig */
  problem: string | null;
  warning: string | null;
  /** Früher erzeugte Dateien für diese Person und diesen Monat, auch zu einer seither stornierten Abrechnung */
  ueberweisungen: { transferId: string; createdAt: Date; executionDate: string; amount: Cents }[];
}

function ibanProblem(iban: string): string | null {
  if (iban === "") return "IBAN fehlt: beim Mitarbeiter eintragen";
  if (!isValidIban(iban)) return `IBAN ${iban} ist ungültig: beim Mitarbeiter berichtigen`;
  return isEwrIban(iban) ? null : `IBAN ${iban} liegt außerhalb des EWR: bitte direkt im Online-Banking überweisen`;
}

/** Überweisungen des Monats je Mitarbeiter, neueste zuerst */
async function fruehereUeberweisungen(year: number, month: number) {
  const rows = await db
    .select({
      employeeId: schema.payslips.employeeId,
      amount: schema.sepaPayslipItems.amount,
      transferId: schema.sepaTransfers.id,
      createdAt: schema.sepaTransfers.createdAt,
      executionDate: schema.sepaTransfers.executionDate,
    })
    .from(schema.sepaPayslipItems)
    .innerJoin(schema.sepaTransfers, eq(schema.sepaTransfers.id, schema.sepaPayslipItems.transferId))
    .innerJoin(schema.payslips, eq(schema.payslips.id, schema.sepaPayslipItems.payslipId))
    .where(and(eq(schema.payslips.year, year), eq(schema.payslips.month, month)))
    .orderBy(desc(schema.sepaTransfers.createdAt));
  return (employeeId: string) => rows.filter((r) => r.employeeId === employeeId).map(({ employeeId: _, ...ueberweisung }) => ueberweisung);
}

/** Was laut Buchhaltung für den Monat noch offen ist, wenn es unter den gebuchten Abrechnungen `gebucht` liegt; sonst null */
async function nurNochOffen(year: number, month: number, gebucht: Cents): Promise<Cents | null> {
  if (gebucht === 0) return null;
  const { kontenrahmen } = await loadCompany();
  const [saldo, spaetere] = await Promise.all([
    lohnverbindlichkeitSaldo(db, LOHN_KONTEN[kontenrahmen].verbLohn, kontenrahmen),
    spaetereLohnAuszahlungen(year, month),
  ]);
  const offen = saldo - spaetere;
  return offen < gebucht ? Math.max(offen, 0) : null;
}

/**
 * Lohnabrechnungen eines Monats zum Überweisen. `nurNochOffen` warnt, etwa wenn ohne Datei schon bezahlt wurde. Zahlungen
 * hängen an keiner Abrechnung: Was von älteren Monaten noch offen ist, zählt mit und kann die Warnung verdecken.
 */
export async function lohnZahlungen(year: number, month: number): Promise<{ abrechnungen: LohnZahlung[]; nurNochOffen: Cents | null }> {
  const [auszahlungen, frueher] = await Promise.all([lohnAuszahlungen(year, month), fruehereUeberweisungen(year, month)]);
  const abrechnungen = auszahlungen.map((a) => ({
    ...a,
    problem: ibanProblem(a.iban),
    warning: a.ibanGeaendert ? "IBAN seit der Abrechnung geändert: prüfe, ob sie von der Person stammt" : null,
    ueberweisungen: frueher(a.employeeId),
  }));
  const gebucht = abrechnungen.filter((a) => a.gebucht).reduce((sum, a) => sum + a.amount, 0);
  return { abrechnungen, nurNochOffen: await nurNochOffen(year, month, gebucht) };
}

export const lohnTransferSchema = z.object({
  bankAccountId: z.uuid(),
  executionDate: z.iso.date(),
  payslipIds: z
    .array(z.uuid())
    .min(1, "Keine Abrechnung ausgewählt")
    .max(500)
    .refine((ids) => new Set(ids).size === ids.length, "Eine Abrechnung ist doppelt ausgewählt"),
});

export type LohnTransferInput = z.infer<typeof lohnTransferSchema>;

/** Erzeugt die pain.001-Datei für die gewählten Abrechnungen und hält sie fest (sepa_transfers, sepa_payslip_items) */
export async function createLohnTransfer(actor: string, input: LohnTransferInput, now = new Date()): Promise<{ id: string; filename: string }> {
  const auftrag = await auftraggeber(input.bankAccountId, input.executionDate, now);
  const rows = await db
    .select({ id: schema.payslips.id, year: schema.payslips.year, month: schema.payslips.month })
    .from(schema.payslips)
    .where(inArray(schema.payslips.id, input.payslipIds));
  const monate = new Map(rows.map((r) => [`${r.year}-${r.month}`, r]));
  const offen = new Map<string, LohnAuszahlung>();
  for (const { year, month } of monate.values()) for (const a of await lohnAuszahlungen(year, month)) offen.set(a.payslipId, a);

  const problems: string[] = [];
  const planned = input.payslipIds.flatMap((payslipId) => {
    const a = offen.get(payslipId);
    if (!a) {
      problems.push("Eine gewählte Abrechnung ist nicht mehr auszuzahlen.");
      return [];
    }
    const problem = ibanProblem(a.iban);
    if (problem) {
      problems.push(`${a.name}: ${problem}`);
      return [];
    }
    const remittance = `Lohn ${monatsname(a.year, a.month)}`;
    return [{ payslipId, transaction: { endToEndId: newId(), amount: a.amount, creditor: { name: a.name, iban: a.iban }, remittance } }];
  });
  if (problems.length > 0) throw new BankError(problems.join(" "));

  return schreibeUeberweisungsdatei(
    actor,
    auftrag,
    planned.map((p) => p.transaction),
    now,
    (tx, transferId) =>
      tx.insert(schema.sepaPayslipItems).values(
        planned.map(({ payslipId, transaction }) => ({
          transferId,
          payslipId,
          endToEndId: transaction.endToEndId,
          amount: transaction.amount,
          creditorName: transaction.creditor.name,
          creditorIban: transaction.creditor.iban,
          remittance: transaction.remittance,
        })),
      ),
  );
}
