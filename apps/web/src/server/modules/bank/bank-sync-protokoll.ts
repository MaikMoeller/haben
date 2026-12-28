import type { schema } from "../../db/index.ts";
import { type AbrufAusloeser, bewerteUmsatzlauf, mitAbrufprotokoll } from "../abrufprotokoll/index.ts";
import type { SyncResult } from "./bank-sync.ts";
import { abzurufendeKonten } from "./konto-stilllegen.ts";

/**
 * Rahmen um einen Kontenabruf: Bewertung und Bezug fürs Abrufprotokoll (#2874), getrennt von der langen Abrufstrecke
 * in bank-sync.ts.
 */
export async function protokolliereBankSync(
  actor: string,
  connection: typeof schema.bankConnections.$inferSelect,
  connectionId: string,
  ausloeser: AbrufAusloeser,
  lauf: () => Promise<SyncResult>,
): Promise<SyncResult> {
  const konten = await abzurufendeKonten(connection.accounts);
  return mitAbrufprotokoll(actor, { anbieter: "bank", verbindungId: connectionId, verbindungName: connection.aspspName, ausloeser, konten }, lauf, (result) =>
    bewerteUmsatzlauf({
      neu: result.added,
      fehler: result.error !== null && !result.konflikt,
      unvollstaendig: result.konflikt === true || result.accounts.some((a) => a.gap !== null || a.complete === false),
      meldung: [result.error, ...result.accounts.flatMap((a) => [a.quelle, ...a.warnings, a.gap])].filter(Boolean).join("\n") || null,
      bezug: result.accounts.map((a) => ({
        art: "konto" as const,
        kontoId: a.accountId,
        kontoName: a.accountName,
        von: a.periodFrom,
        bis: a.periodTo,
        neu: a.added,
      })),
    }),
  );
}
