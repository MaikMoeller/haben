import { formatEuro, kz83LautProtokollPasst, periodKey, vatReturnSendProblem, type Cents, type VatPeriod } from "@haben/core";
import { transferticketProblem } from "@haben/elster";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { lockFileUse } from "../../db/file-in-use.ts";
import { db, schema } from "../../db/index.ts";
import { loadFile, sha256Of, storeFile } from "../../storage.ts";
import { today } from "../../today.ts";
import { SPERRE, underSendLock } from "../elster/index.ts";
import { berechnet, saveDraft, VatError, type VatReturn } from "./vat.ts";
import { abgabetagProblem, protocolFilename, protokollProblem } from "./vermerk-protokoll.ts";
import { loadFrequencies, periodProblem } from "./zeitraum.ts";

/*
 * Abgabe vermerken: Eine Voranmeldung, die außerhalb von Haben abgegeben wurde (XML-Import in Mein ELSTER, Erweiterung
 * „Haben für Mein ELSTER“, KI-Assistent), wird mit Tag der Abgabe, Transferticket und Übermittlungsprotokoll an der
 * Anmeldung festgehalten und festgeschrieben wie nach einer Übermittlung über ERiC (submitReturn). Die Frist ist damit
 * erledigt, und die Zahllast wird ein offener Posten (zahlung.ts), außer bei einer schon außerhalb von Haben bezahlten Anmeldung.
 */

export interface VermerkInput {
  /** Tag der Abgabe laut Übermittlungsprotokoll, JJJJ-MM-TT */
  filedOn: string;
  transferTicket: string;
  /** Kz 83 laut Protokoll in Cent; muss der Anmeldung entsprechen, bei einer berechneten auch Kz 83 aus der gebuchten Steuer */
  kz83: Cents;
  /** Übermittlungsprotokoll aus Mein ELSTER (PDF) */
  file: { bytes: Uint8Array; filename: string };
  /** Außerhalb von Haben bezahlt, mit oder ohne übernommenes Journal (#2649, #2866) */
  paidInPreviousBooks?: boolean;
}

/** Was gegen die Eingaben spricht, die ohne Datenbank prüfbar sind, oder null */
function vermerkProblem(input: VermerkInput, period: VatPeriod, heute: string): string | null {
  const tagProblem = abgabetagProblem(input.filedOn, period, heute);
  if (tagProblem) return tagProblem;
  // Dasselbe Muster wie im Jahresvermerk aus @haben/elster; die Meldung nennen beide gleich
  const ticketProblem = transferticketProblem(input.transferTicket);
  if (ticketProblem) return ticketProblem;
  return protokollProblem(input.file.bytes);
}

/**
 * Vermerkt die Abgabe außerhalb von Haben. Unter derselben Sendesperre wie die Übermittlung über ERiC, damit nicht beide
 * zugleich festschreiben. Ein berechneter Entwurf wird vorher auf den Stand der Buchungen gebracht, wie vor dem Senden.
 * Weicht Kz 83 laut Protokoll von der Anmeldung ab, lehnt Haben ab: Dann ist beim Finanzamt etwas anderes angekommen,
 * und die Anmeldung müsste erst angepasst (manuell überschrieben) werden. Ausnahme ist bei einer berechneten Anmeldung
 * Kz 83 aus der gebuchten Steuer statt aus den Bemessungsgrundlagen in vollen Euro (`kz83LautProtokollPasst`, #2646): Dann
 * gilt Kz 83 laut Protokoll und wird mit der Anmeldung festgeschrieben; Posten und Abgleich laufen über sie. Die gebuchte
 * Steuer wird unter der Sperre gelesen und gilt nur, wenn die Kennzahlen dort noch dem Entwurf entsprechen.
 * Der Zahlungsstatus wird mit dem Vermerk festgeschrieben.
 */
export function vermerkeAbgabe(actor: string, returnId: string, input: VermerkInput, heute = today()): Promise<VatReturn> {
  return underSendLock(SPERRE.ustva(returnId), "send", async () => {
    let [vatReturn] = await db.select().from(schema.vatReturns).where(eq(schema.vatReturns.id, returnId));
    if (!vatReturn) throw new VatError("Anmeldung nicht gefunden.");
    const sendProblem = vatReturnSendProblem(vatReturn);
    if (sendProblem) throw new VatError(sendProblem);
    const problem = vermerkProblem(input, vatReturn, heute) ?? (vatReturn.berichtigt ? null : periodProblem(await loadFrequencies(), vatReturn));
    if (problem) throw new VatError(problem);
    const transferTicket = input.transferTicket.trim();
    const [usedTicket] = await db
      .select({ year: schema.vatReturns.year, month: schema.vatReturns.month })
      .from(schema.vatReturns)
      .where(and(eq(schema.vatReturns.transferTicket, transferTicket), ne(schema.vatReturns.id, returnId)));
    if (usedTicket) throw new VatError(`Das Transferticket ist schon bei der Voranmeldung ${periodKey(usedTicket)} vermerkt.`);
    if (vatReturn.source === "berechnet") {
      vatReturn = await saveDraft(actor, { year: vatReturn.year, month: vatReturn.month }, { mode: "berechnet" });
    }
    const sha256 = sha256Of(input.file.bytes);
    return withActor(actor, async (tx) => {
      const [locked] = await tx.select().from(schema.vatReturns).where(eq(schema.vatReturns.id, returnId)).for("update");
      if (!locked) throw new VatError("Anmeldung nicht gefunden.");
      const lockedProblem = vatReturnSendProblem(locked);
      if (lockedProblem) throw new VatError(lockedProblem);
      // Die gebuchte Steuer gilt nur zu den Kennzahlen, die festgeschrieben werden: Hat seit dem Entwurf jemand gebucht, neu vermerken
      const frisch = locked.source === "berechnet" ? await berechnet({ year: locked.year, month: locked.month }, tx) : null;
      if (frisch && Object.entries(frisch.werte).some(([feld, wert]) => locked[feld as keyof typeof frisch.werte] !== wert)) {
        throw new VatError("Die Buchungen des Zeitraums haben sich gerade geändert. Prüfe die Voranmeldung und vermerke die Abgabe noch einmal.");
      }
      const wieGebucht = frisch ? frisch.kz83WieGebucht : locked.kz83;
      if (!kz83LautProtokollPasst(locked, input.kz83, wieGebucht)) {
        throw new VatError(
          `Kz 83 laut Protokoll (${formatEuro(input.kz83)}) weicht von der Voranmeldung (${formatEuro(locked.kz83)}) ab. Gemeldet ist also etwas anderes; passe die Anmeldung an (Werte von Hand ändern, mit Begründung) und vermerke dann.`,
        );
      }
      await lockFileUse(tx, sha256);
      await storeFile(input.file.bytes);
      await tx.insert(schema.vatReturnFilings).values({
        vatReturnId: returnId,
        filedOn: input.filedOn,
        transferTicket,
        kz83: input.kz83,
        filename: protocolFilename(input.file.filename),
        sha256,
        size: input.file.bytes.byteLength,
        paidInPreviousBooks: input.paidInPreviousBooks ?? false,
      });
      // now() ist der Beginn der Transaktion: Daran erkennt der Trigger beim Commit, dass Vermerk und Festschreibung zusammengehören
      const now = sql`now()`;
      const [sent] = await tx
        .update(schema.vatReturns)
        .set({ kz83: input.kz83, status: "sent", transferTicket, sentAt: now, lockedAt: now, updatedAt: now })
        .where(eq(schema.vatReturns.id, returnId))
        .returning();
      return sent!;
    });
  });
}

export type VatReturnFiling = Omit<typeof schema.vatReturnFilings.$inferSelect, "sha256">;

/** Abgabevermerke der Anmeldungen, für Verlauf und Archiv */
export async function filingsFor(returnIds: string[]): Promise<VatReturnFiling[]> {
  if (returnIds.length === 0) return [];
  const f = schema.vatReturnFilings;
  return db
    .select({
      id: f.id,
      vatReturnId: f.vatReturnId,
      filedOn: f.filedOn,
      transferTicket: f.transferTicket,
      kz83: f.kz83,
      filename: f.filename,
      size: f.size,
      createdAt: f.createdAt,
      paidInPreviousBooks: f.paidInPreviousBooks,
    })
    .from(f)
    .where(inArray(f.vatReturnId, returnIds))
    .orderBy(asc(f.createdAt));
}

/** Übermittlungsprotokoll eines Vermerks zum Anzeigen; die Datei prüft loadFile gegen ihren SHA-256 */
export async function loadFilingProtocol(id: string): Promise<{ pdf: Uint8Array; filename: string } | null> {
  const [row] = await db
    .select({ sha256: schema.vatReturnFilings.sha256, filename: schema.vatReturnFilings.filename })
    .from(schema.vatReturnFilings)
    .where(eq(schema.vatReturnFilings.id, id));
  if (!row) return null;
  return { pdf: new Uint8Array(await loadFile(row.sha256)), filename: row.filename };
}
