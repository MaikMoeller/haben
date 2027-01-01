import { randomUUID } from "node:crypto";
import { invoiceVerrechnungPosting } from "@haben/core";
import { schema, type Tx } from "../../db/index.ts";
import { openBooks, post } from "../buchhaltung/index.ts";
import { withAdvanceVatChange } from "./advance-vat.ts";

/* Schreibt und bucht eine geprüfte Verrechnung; geprüft wird davor (verrechnung.ts, fremdkorrektur-aufhebung.ts) */

type Seite = { id: string; number: string | null };

export const verrechnungsBeschreibung = (ziel: { number: string | null }, korrektur: { number: string | null }) =>
  `Verrechnung · Rechnung ${ziel.number} mit Korrektur ${korrektur.number}`;

export async function bucheVerrechnung(tx: Tx, actor: string, ziel: Seite, korrektur: Seite, eingabe: { amount: number; date: string; note: string }) {
  const { amount, date, note } = eingabe;
  const settlementId = randomUUID();
  // Betrag mit dem Vorzeichen einer Zahlung: positiv bei der Rechnung, deren offener Rest sinkt, negativ bei der
  // Korrektur, deren Guthaben sich abbaut. Aus den offenen Resten gebildet, nicht aus der Rolle des geöffneten Belegs.
  // Tilgt die Verrechnung den Anspruch einer Korrektur ohne Kennzeichen, ändert sich die bis zur Rückzahlung gehaltene Steuer
  const rows = await withAdvanceVatChange(
    tx,
    korrektur.id,
    () =>
      tx
        .insert(schema.invoiceSettlements)
        .values([
          { invoiceId: ziel.id, counterInvoiceId: korrektur.id, settlementId, date, amount, note, createdBy: actor },
          { invoiceId: korrektur.id, counterInvoiceId: ziel.id, settlementId, date, amount: -amount, note, createdBy: actor },
        ])
        .returning({ id: schema.invoiceSettlements.id }),
    { verrechnetAm: date },
  );
  const company = await openBooks(tx);
  for (const [seite, betrag] of [
    [rows[0]!, amount],
    [rows[1]!, -amount],
  ] as const) {
    await post(tx, company, {
      date,
      description: verrechnungsBeschreibung(ziel, korrektur),
      sourceType: "verrechnung",
      sourceId: seite.id,
      lines: invoiceVerrechnungPosting(betrag, company.kontenrahmen),
    });
  }
  return { ids: rows.map((r) => r.id), amount, date };
}
